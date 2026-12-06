"""
Exact money parsing and display for fund operations.

Amounts arrive as strings (or JSON numbers) and are parsed straight to Decimal,
never through float arithmetic. A value with more decimals than the currency
allows is rejected rather than rounded: silently turning 10.005 into 10.01 would
move a centavo nobody typed.
"""
import re
from decimal import Decimal, InvalidOperation

from .errors import FundError

CENT = Decimal('0.01')
# Largest value a DecimalField(12, 2) holds.
MAX_AMOUNT = Decimal('9999999999.99')

# ISO 4217 currencies with no minor unit. Everything else gets two decimals,
# which is also all the storage keeps (DecimalField(12, 2)), so three-decimal
# currencies (KWD, BHD) are limited to two here as everywhere else in the API.
ZERO_DECIMAL_CURRENCIES = frozenset({
    'BIF', 'CLP', 'DJF', 'GNF', 'ISK', 'JPY', 'KMF', 'KRW', 'PYG', 'RWF',
    'UGX', 'UYI', 'VND', 'VUV', 'XAF', 'XOF', 'XPF',
})

SYMBOLS = {'PHP': '₱', 'USD': '$', 'EUR': '€', 'GBP': '£', 'JPY': '¥'}

# "1250", "1250.5", "1,250.50": thousands separators only in groups of three.
_AMOUNT_RE = re.compile(r'^(\d{1,3}(,\d{3})+|\d+)(\.\d+)?$')


def currency_decimals(currency):
    return 0 if currency in ZERO_DECIMAL_CURRENCIES else 2


def _invalid(message='Enter an amount above zero.', field=None):
    data = {'field': field} if field else {}
    return FundError('amount_invalid', message, **data)


def parse_amount(raw, currency, *, allow_zero=False, field=None):
    """A non-negative Decimal with at most the currency's decimals, or FundError(amount_invalid)."""
    if isinstance(raw, bool) or raw is None:
        raise _invalid(field=field)
    if isinstance(raw, Decimal):
        value = raw
    elif isinstance(raw, int):
        value = Decimal(raw)
    elif isinstance(raw, float):
        # repr(float) is the shortest string that round-trips, so 2500.5 is
        # read as exactly 2500.5, not as its binary approximation.
        value = Decimal(repr(raw))
    elif isinstance(raw, str):
        text = raw.strip()
        if not _AMOUNT_RE.match(text):
            raise _invalid(field=field)
        value = Decimal(text.replace(',', ''))
    else:
        raise _invalid(field=field)

    try:
        if not value.is_finite():
            raise _invalid(field=field)
        places = -value.normalize().as_tuple().exponent
    except InvalidOperation:
        raise _invalid(field=field)

    allowed = currency_decimals(currency)
    if places > allowed:
        if allowed == 0:
            raise _invalid(f'{currency} amounts have no decimals.', field=field)
        raise _invalid(f'Use at most {allowed} decimal places.', field=field)
    if value < 0 or (value == 0 and not allow_zero):
        raise _invalid(field=field)
    if value > MAX_AMOUNT:
        raise _invalid('That amount is too large.', field=field)
    return value.quantize(CENT)


def format_money(amount, currency):
    """'₱10,000.00', '¥1,500', 'CAD 12.00'. For messages only, never for arithmetic."""
    amount = Decimal(amount)
    places = currency_decimals(currency)
    digits = f'{abs(amount):,.{places}f}'
    sign = '-' if amount < 0 else ''
    symbol = SYMBOLS.get(currency)
    return f'{sign}{symbol}{digits}' if symbol else f'{sign}{currency} {digits}'


def money_str(amount):
    """The API's money format: a decimal string with two places."""
    return str(Decimal(amount).quantize(CENT))
