"""
Currency conversion against hand-typed FX rates.

Every rate is quoted against the base currency (settings.BASE_CURRENCY). A
conversion between two non-base currencies pivots through the base.

The rule that matters: conversion never guesses. If no rate exists on or before
the date asked for, it raises MissingRateError rather than silently using 1 or
a future rate, because a wrong net worth that looks right is worse than an
error the user can fix by typing in one rate.
"""
from bisect import bisect_right
from collections import defaultdict
from decimal import Decimal, ROUND_HALF_UP

from django.conf import settings

CENT = Decimal('0.01')


def base_currency():
    return settings.BASE_CURRENCY


class MissingRateError(Exception):
    def __init__(self, currency, on_date):
        self.currency = currency
        self.on_date = on_date
        super().__init__(
            f'No {currency}->{base_currency()} rate on or before {on_date}. '
            f'Add one under FX rates.'
        )


def quantize_money(amount):
    return Decimal(amount).quantize(CENT, rounding=ROUND_HALF_UP)


class RateBook:
    """
    All of one user's rates, loaded with a single query and looked up in
    memory. Build one per request (or per report) and reuse it; it does not
    see rates added after it was built.
    """

    def __init__(self, user):
        from .models import FxRate

        series = defaultdict(list)
        for currency, on_date, rate in (
            FxRate.objects.filter(user=user).order_by('currency', 'date').values_list('currency', 'date', 'rate')
        ):
            series[currency].append((on_date, rate))
        self._dates = {cur: [d for d, _ in rows] for cur, rows in series.items()}
        self._rates = {cur: [r for _, r in rows] for cur, rows in series.items()}

    def rate_to_base(self, currency, on_date):
        """Base units per one unit of `currency`, using the latest rate on or before `on_date`."""
        if currency == base_currency():
            return Decimal('1')
        dates = self._dates.get(currency)
        if not dates:
            raise MissingRateError(currency, on_date)
        idx = bisect_right(dates, on_date) - 1
        if idx < 0:
            raise MissingRateError(currency, on_date)
        return self._rates[currency][idx]

    def convert(self, amount, from_currency, on_date, to_currency=None, quantize=True):
        """Convert `amount` from one currency to another (default: the base) as of `on_date`."""
        to_currency = to_currency or base_currency()
        amount = Decimal(amount)
        if from_currency == to_currency:
            result = amount
        else:
            in_base = amount * self.rate_to_base(from_currency, on_date)
            result = in_base / self.rate_to_base(to_currency, on_date)
        return quantize_money(result) if quantize else result

    def try_convert(self, amount, from_currency, on_date, to_currency=None):
        """Like convert(), but returns None instead of raising when a rate is missing."""
        try:
            return self.convert(amount, from_currency, on_date, to_currency)
        except MissingRateError:
            return None


def convert(user, amount, currency, on_date, to_currency=None):
    """One-off conversion. For many conversions build a RateBook once instead."""
    return RateBook(user).convert(amount, currency, on_date, to_currency)
