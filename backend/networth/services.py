"""
Valuing accounts on any date, and the net worth series built from that.

Each account is valued by its mode (derived from account_type):
  * ledger: opening_balance (from opened_on) + signed transactions up to the date
  * manual: the latest ValuationEntry on or before the date
  * market: holdings on the date x latest price on or before it

then converted to the base currency (PHP) with the FX rate on that date.
Everything for one user is loaded once, so a 24-point series costs a handful
of queries, not one per account per point.
"""
import calendar
from bisect import bisect_right
from collections import defaultdict
from datetime import date, timedelta
from itertools import islice

from django.utils import timezone
from decimal import Decimal

from accounts.models import Account, ValuationEntry
from fx.services import RateBook, MissingRateError, base_currency, quantize_money
from investments.models import InvestmentTransaction, Security
from investments.services import PriceBook, positions_as_of
from transactions.models import Transaction

ZERO = Decimal('0')
MAX_POINTS = 400


class Valuer:
    def __init__(self, user):
        self.user = user
        self.accounts = list(Account.objects.filter(user=user))
        self.rates = RateBook(user)

        # Ledger: per account, dates and running totals of signed amounts.
        self._tx_dates = defaultdict(list)
        self._tx_running = defaultdict(list)
        running = defaultdict(lambda: ZERO)
        for account_id, on_date, kind, amount in (
            Transaction.objects.filter(account__user=user)
            .order_by('account_id', 'transaction_date')
            .values_list('account_id', 'transaction_date', 'transaction_type', 'amount')
        ):
            running[account_id] += amount if kind == 'income' else -amount
            dates = self._tx_dates[account_id]
            if dates and dates[-1] == on_date:
                self._tx_running[account_id][-1] = running[account_id]
            else:
                dates.append(on_date)
                self._tx_running[account_id].append(running[account_id])

        # Manual: valuation entries per account, oldest first.
        self._val_dates = defaultdict(list)
        self._val_values = defaultdict(list)
        for account_id, on_date, value in (
            ValuationEntry.objects.filter(account__user=user)
            .order_by('account_id', 'date')
            .values_list('account_id', 'date', 'value')
        ):
            self._val_dates[account_id].append(on_date)
            self._val_values[account_id].append(value)

        # Market: trades, securities and prices.
        self.trades = list(InvestmentTransaction.objects.filter(account__user=user))
        self.securities = {s.id: s for s in Security.objects.filter(user=user)}
        self.prices = PriceBook(list(self.securities.values()), self.trades)

    # -- per-account values, in the account's own currency ------------------

    def ledger_value(self, account, on_date):
        dates = self._tx_dates.get(account.id, [])
        idx = bisect_right(dates, on_date) - 1
        moved = self._tx_running[account.id][idx] if idx >= 0 else ZERO
        opening = account.opening_balance if on_date >= account.opened_on else ZERO
        return opening + moved

    def manual_value(self, account, on_date):
        dates = self._val_dates.get(account.id, [])
        idx = bisect_right(dates, on_date) - 1
        return self._val_values[account.id][idx] if idx >= 0 else ZERO

    def market_value(self, account, on_date):
        """Market value in the account's currency. Raises MissingRateError."""
        trades = [t for t in self.trades if t.account_id == account.id]
        total = ZERO
        for (_, security_id), pos in positions_as_of(trades, on_date).items():
            if pos.quantity == 0:
                continue
            price, _, _ = self.prices.price_on(security_id, on_date)
            if price is None:
                continue
            security = self.securities[security_id]
            total += self.rates.convert(
                pos.quantity * price, security.currency, on_date, account.currency, quantize=False
            )
        return quantize_money(total)

    def value(self, account, on_date):
        mode = account.valuation_mode
        if mode == 'manual':
            return self.manual_value(account, on_date)
        if mode == 'market':
            return self.market_value(account, on_date)
        return self.ledger_value(account, on_date)

    def value_base(self, account, on_date):
        """Value in the base currency. Raises MissingRateError."""
        return self.rates.convert(self.value(account, on_date), account.currency, on_date)

    def is_open_on(self, account, on_date):
        if on_date >= account.opened_on:
            return True
        # Activity dated before opened_on still counts from its own date.
        for dates in (self._tx_dates, self._val_dates):
            seq = dates.get(account.id)
            if seq and seq[0] <= on_date:
                return True
        return any(t.account_id == account.id and t.date <= on_date for t in self.trades)

    # -- totals ---------------------------------------------------------------

    def point(self, on_date):
        assets = liabilities = ZERO
        missing = []
        for account in self.accounts:
            if not self.is_open_on(account, on_date):
                continue
            try:
                value = self.value_base(account, on_date)
            except MissingRateError as exc:
                missing.append((exc.currency, exc.on_date))
                continue
            if account.is_liability:
                # Liabilities are stored signed (negative = owed); report the
                # amount owed as a positive number.
                liabilities -= value
            else:
                assets += value
        return {
            'date': on_date.isoformat(),
            'assets': str(quantize_money(assets)),
            'liabilities': str(quantize_money(liabilities)),
            'net_worth': str(quantize_money(assets - liabilities)),
            'complete': not missing,
        }, missing

    def earliest_date(self):
        candidates = [a.opened_on for a in self.accounts]
        candidates += [seq[0] for seq in self._tx_dates.values() if seq]
        candidates += [seq[0] for seq in self._val_dates.values() if seq]
        candidates += [t.date for t in self.trades]
        return min(candidates) if candidates else None


def _plus_days(day, days):
    """`day` + `days`, or None past date.max (9999-12-31), which is past any `end` too."""
    try:
        return day + timedelta(days=days)
    except OverflowError:
        return None


def iter_period_ends(start, end, interval):
    """
    Lazily, the dates to sample: the end of each period from start to end,
    with `end` itself last.

    A generator so a caller can stop after MAX_POINTS + 1 dates: `from` and
    `to` are any dates the client sends, and building the whole list first
    let one request with a daily interval over years 1 to 9999 allocate
    3.6 million dates before the point cap rejected it.
    """
    if interval == 'day':
        current = start
        while current is not None and current <= end:
            yield current
            current = _plus_days(current, 1)
    elif interval == 'week':
        # Sundays, then `end`.
        current = _plus_days(start, 6 - start.weekday())
        while current is not None and current < end:
            yield current
            current = _plus_days(current, 7)
        yield end
    else:  # month
        year, month = start.year, start.month
        while True:
            # December 9999 ends on date.max, which is >= any end, so the
            # year never runs past 9999.
            last = date(year, month, calendar.monthrange(year, month)[1])
            if last >= end:
                break
            yield last
            month += 1
            if month == 13:
                year, month = year + 1, 1
        yield end


def period_ends(start, end, interval):
    """Every date iter_period_ends() yields, as a list."""
    return list(iter_period_ends(start, end, interval))


def net_worth_series(user, start=None, end=None, interval='month'):
    valuer = Valuer(user)
    end = end or timezone.localdate()
    if start is None:
        earliest = valuer.earliest_date()
        start = min(earliest, end) if earliest else end
    if start > end:
        raise ValueError('`from` must be on or before `to`.')

    # Take one more than the cap: if it is there, the range is too long, and
    # nothing beyond it is ever computed.
    dates = list(islice(iter_period_ends(start, end, interval), MAX_POINTS + 1))
    if len(dates) > MAX_POINTS:
        raise ValueError(
            f'That range has more than {MAX_POINTS} points; use a wider interval or a shorter range.'
        )

    points = []
    missing_first = {}
    for on_date in dates:
        point, missing = valuer.point(on_date)
        points.append(point)
        for currency, needed_on in missing:
            missing_first.setdefault(currency, needed_on)

    accounts = []
    for account in valuer.accounts:
        try:
            value = valuer.value(account, end)
        except MissingRateError:
            value = None
        value_base = None
        if value is not None:
            value_base = valuer.rates.try_convert(value, account.currency, end)
        accounts.append({
            'id': str(account.id),
            'name': account.name,
            'account_type': account.account_type,
            'classification': account.classification,
            'valuation_mode': account.valuation_mode,
            'currency': account.currency,
            'value': None if value is None else str(value),
            'value_base': None if value_base is None else str(value_base),
        })

    return {
        'base_currency': base_currency(),
        'interval': interval,
        'from': start.isoformat(),
        'to': end.isoformat(),
        'points': points,
        'accounts': accounts,
        'missing_rates': [
            {'currency': c, 'needed_on': d.isoformat()} for c, d in sorted(missing_first.items())
        ],
    }
