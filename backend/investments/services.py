"""
Investment bookkeeping: recording trades with their cash legs, and deriving
holdings (quantity, average cost, market value) from trade rows.
"""
from bisect import bisect_right
from collections import defaultdict
from dataclasses import dataclass, field
from decimal import Decimal

from django.db import transaction as db_transaction

from fx.services import quantize_money
from transactions.models import Transaction
from .models import InvestmentTransaction, Price

ZERO = Decimal('0')


class InvestmentError(ValueError):
    pass


def plain_decimal(value):
    """
    A quantity as plain digits without trailing zeros: 10.00000000 -> '10'.

    `Decimal.normalize()` alone switches to exponent form when it strips
    zeros left of the point (str(Decimal('10').normalize()) is '1E+1'), which
    is not something to show a person or send to a client.
    """
    return format(Decimal(value).normalize(), 'f')


def trade_amount(kind, quantity, price, fees, amount=None):
    """Total in the security's currency: cost incl. fees, proceeds net of fees, or the dividend."""
    if kind == 'buy':
        return quantize_money(quantity * price + fees)
    if kind == 'sell':
        return quantize_money(quantity * price - fees)
    return quantize_money(amount)


def quantity_held(account, security, on_date=None, exclude_pk=None):
    rows = InvestmentTransaction.objects.filter(account=account, security=security, kind__in=('buy', 'sell'))
    if on_date is not None:
        rows = rows.filter(date__lte=on_date)
    if exclude_pk is not None:
        rows = rows.exclude(pk=exclude_pk)
    held = ZERO
    for kind, qty in rows.values_list('kind', 'quantity'):
        held += qty if kind == 'buy' else -qty
    return held


def record_investment_transaction(
    *,
    account,
    security,
    kind,
    on_date,
    quantity=ZERO,
    price=ZERO,
    fees=ZERO,
    amount=None,
    cash_account=None,
    cash_amount=None,
    note='',
):
    quantity = Decimal(quantity or 0)
    price = Decimal(price or 0)
    fees = Decimal(fees or 0)

    if account.valuation_mode != 'market':
        raise InvestmentError(f'{account.name} is not an investment account.')
    if security.user_id != account.user_id:
        raise InvestmentError('Security not found.')
    if fees < 0:
        raise InvestmentError('Fees cannot be negative.')

    if kind in ('buy', 'sell'):
        if quantity <= 0:
            raise InvestmentError('Quantity must be greater than zero.')
        if price < 0:
            raise InvestmentError('Price cannot be negative.')
    elif kind == 'dividend':
        if amount is None or Decimal(amount) <= 0:
            raise InvestmentError('Enter the dividend amount received.')
        quantity, price = ZERO, ZERO
    else:
        raise InvestmentError(f'Unknown kind {kind!r}.')

    total = trade_amount(kind, quantity, price, fees, amount)
    if kind == 'sell' and total < 0:
        raise InvestmentError('Fees are larger than the sale proceeds.')

    if cash_account is not None:
        if cash_account.user_id != account.user_id:
            raise InvestmentError('Cash account not found.')
        if cash_account.valuation_mode != 'ledger':
            raise InvestmentError(f'{cash_account.name} is not a cash account.')
        if cash_amount in (None, ''):
            if cash_account.currency != security.currency:
                raise InvestmentError(
                    f'{security.symbol} trades in {security.currency} but {cash_account.name} is in '
                    f'{cash_account.currency}: enter the cash amount in {cash_account.currency}.'
                )
            cash_amount = total
        cash_amount = quantize_money(cash_amount)
        if cash_amount <= 0:
            raise InvestmentError('Cash amount must be greater than zero.')
    else:
        cash_amount = None

    with db_transaction.atomic():
        if kind == 'sell':
            # Lock-free check is fine for a single-user ledger; the atomic block
            # still keeps the trade and its cash leg together.
            held = quantity_held(account, security, on_date)
            if quantity > held:
                raise InvestmentError(
                    f'You held {plain_decimal(held)} {security.symbol} on {on_date}; '
                    f'cannot sell {plain_decimal(quantity)}.'
                )

        cash_leg = None
        if cash_account is not None:
            cash_leg = Transaction.objects.create(
                account=cash_account,
                # A buy is cash out; a sell or dividend is cash in.
                transaction_type='expense' if kind == 'buy' else 'income',
                amount=cash_amount,
                category='Dividends' if kind == 'dividend' else 'Investments',
                description=f'{kind.capitalize()} {security.symbol}' + (f': {note}' if note else ''),
                transaction_date=on_date,
                # Dividends are real income; buys and sells only move money
                # between cash and holdings, so they are marked as trades.
                transfer_role=None if kind == 'dividend' else 'trade',
            )

        return InvestmentTransaction.objects.create(
            account=account,
            security=security,
            kind=kind,
            date=on_date,
            quantity=quantity,
            price=price,
            fees=fees,
            amount=total,
            cash_account=cash_account,
            cash_amount=cash_amount,
            cash_transaction=cash_leg,
            note=note,
        )


def delete_investment_transaction(obj):
    """Delete a trade and its cash leg. Refuses if it would leave a negative position."""
    with db_transaction.atomic():
        if obj.kind == 'buy':
            rows = list(
                InvestmentTransaction.objects.filter(
                    account=obj.account, security=obj.security, kind__in=('buy', 'sell')
                ).exclude(pk=obj.pk).order_by('date', 'created_at').values_list('kind', 'quantity')
            )
            running = ZERO
            for kind, qty in rows:
                running += qty if kind == 'buy' else -qty
                if running < 0:
                    raise InvestmentError(
                        'Deleting this buy would leave later sells without shares. Delete those sells first.'
                    )
        obj.delete()


class PriceBook:
    """Latest known price per security on or before a date, loaded once."""

    def __init__(self, securities, trades=()):
        dates, closes = defaultdict(list), defaultdict(list)
        for security_id, on_date, close in (
            Price.objects.filter(security__in=securities).order_by('security_id', 'date').values_list(
                'security_id', 'date', 'close'
            )
        ):
            dates[security_id].append(on_date)
            closes[security_id].append(close)
        self._dates, self._closes = dates, closes

        # Fallback when no price was typed in: the price of the latest trade.
        trade_dates, trade_prices = defaultdict(list), defaultdict(list)
        for t in sorted((t for t in trades if t.kind in ('buy', 'sell')), key=lambda t: (t.date, t.created_at)):
            trade_dates[t.security_id].append(t.date)
            trade_prices[t.security_id].append(t.price)
        self._trade_dates, self._trade_prices = trade_dates, trade_prices

    @staticmethod
    def _latest(dates, values, on_date):
        idx = bisect_right(dates, on_date) - 1
        if idx < 0:
            return None, None
        return values[idx], dates[idx]

    def price_on(self, security_id, on_date):
        """(price, price_date, source) or (None, None, None) if nothing is known yet."""
        price, at = self._latest(self._dates.get(security_id, []), self._closes.get(security_id, []), on_date)
        trade_price, trade_at = self._latest(
            self._trade_dates.get(security_id, []), self._trade_prices.get(security_id, []), on_date
        )
        if price is not None and (trade_at is None or at >= trade_at):
            return price, at, 'price'
        if trade_price is not None:
            return trade_price, trade_at, 'trade'
        return None, None, None


@dataclass
class Position:
    quantity: Decimal = ZERO
    cost: Decimal = ZERO  # average-cost basis, in the security's currency
    dividends: Decimal = ZERO
    realized: Decimal = ZERO


def positions_as_of(trades, on_date=None):
    """
    {(account_id, security_id): Position} from trade rows, using the average
    cost method: a sell removes cost in proportion to the units sold.
    """
    positions = defaultdict(Position)
    for t in sorted(trades, key=lambda t: (t.date, t.created_at)):
        if on_date is not None and t.date > on_date:
            continue
        pos = positions[(t.account_id, t.security_id)]
        if t.kind == 'buy':
            pos.quantity += t.quantity
            pos.cost += t.amount
        elif t.kind == 'sell':
            if pos.quantity > 0:
                cost_removed = pos.cost * (t.quantity / pos.quantity)
            else:
                cost_removed = ZERO
            pos.realized += t.amount - cost_removed
            pos.quantity -= t.quantity
            pos.cost -= cost_removed
            if pos.quantity == 0:
                pos.cost = ZERO
        else:
            pos.dividends += t.amount
    return positions
