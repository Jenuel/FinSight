import uuid
from decimal import Decimal

from django.conf import settings
from django.core.validators import MinValueValidator
from django.db import models, transaction as db_transaction
from django.utils import timezone

from accounts.models import Account, iso_currency_validator


class Security(models.Model):
    """
    Something you can hold units of. v1 is shaped for ETFs, but `asset_type`
    stays general so stocks, funds or crypto need only a new value, not a table.
    """
    ASSET_TYPE_CHOICES = [
        ('etf', 'ETF'),
        ('stock', 'Stock'),
        ('fund', 'Mutual fund / UITF'),
        ('bond', 'Bond'),
        ('crypto', 'Crypto'),
        ('other', 'Other'),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='securities')
    symbol = models.CharField(max_length=20)
    name = models.CharField(max_length=200, blank=True, default='')
    exchange = models.CharField(max_length=20, blank=True, default='')
    asset_type = models.CharField(max_length=20, choices=ASSET_TYPE_CHOICES, default='etf')
    # Prices and trade amounts for this security are in this currency (a
    # US-listed ETF trades in USD even when the account is funded in PHP).
    currency = models.CharField(max_length=3, default='USD', validators=[iso_currency_validator])
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['symbol']
        verbose_name_plural = 'securities'
        constraints = [
            models.UniqueConstraint(fields=['user', 'symbol', 'exchange'], name='unique_security_per_user'),
        ]

    def __str__(self):
        return f"{self.symbol}{f' ({self.exchange})' if self.exchange else ''}"


class Price(models.Model):
    """A closing price for a security on a date. Typed in by hand for v1."""
    SOURCE_CHOICES = [('manual', 'Manual')]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    security = models.ForeignKey(Security, on_delete=models.CASCADE, related_name='prices')
    date = models.DateField()
    close = models.DecimalField(max_digits=20, decimal_places=6, validators=[MinValueValidator(Decimal('0'))])
    source = models.CharField(max_length=20, choices=SOURCE_CHOICES, default='manual')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-date']
        constraints = [
            models.UniqueConstraint(fields=['security', 'date'], name='unique_price_per_day'),
        ]

    def __str__(self):
        return f"{self.security.symbol} {self.close} on {self.date}"


class InvestmentTransaction(models.Model):
    """
    A buy, sell or dividend in an investment account.

    Holdings are DERIVED from these rows (see investments.services), never
    stored, which is the same rule the cash ledger follows for balances.

    When `cash_account` is set, the matching cash Transaction is written in the
    same atomic block (a buy debits it, a sell or dividend credits it), so the
    cash and investment sides cannot disagree. Rows are create-and-delete only:
    to correct one, delete it and record it again.
    """
    KIND_CHOICES = [
        ('buy', 'Buy'),
        ('sell', 'Sell'),
        ('dividend', 'Dividend'),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    account = models.ForeignKey(Account, on_delete=models.CASCADE, related_name='investment_transactions')
    security = models.ForeignKey(Security, on_delete=models.PROTECT, related_name='transactions')
    date = models.DateField(default=timezone.localdate)
    kind = models.CharField(max_length=10, choices=KIND_CHOICES)
    # 8 places: fractional ETF shares and crypto units.
    quantity = models.DecimalField(max_digits=20, decimal_places=8, default=Decimal('0'))
    # Per unit, in the security's currency. 6 places for sub-centavo NAVs.
    price = models.DecimalField(max_digits=20, decimal_places=6, default=Decimal('0'))
    fees = models.DecimalField(max_digits=14, decimal_places=2, default=Decimal('0'))
    # Total in the security's currency: cost incl. fees (buy), proceeds net of
    # fees (sell), or the cash paid out (dividend).
    amount = models.DecimalField(max_digits=14, decimal_places=2)
    cash_account = models.ForeignKey(
        Account, on_delete=models.SET_NULL, null=True, blank=True, related_name='funded_investment_transactions'
    )
    # The cash leg's amount in the cash account's currency. Equal to `amount`
    # when the currencies match; typed in when they differ (the rate your
    # broker actually gave you).
    cash_amount = models.DecimalField(max_digits=14, decimal_places=2, null=True, blank=True)
    cash_transaction = models.OneToOneField(
        'transactions.Transaction',
        on_delete=models.SET_NULL,
        null=True,
        blank=True,
        related_name='investment_transaction',
    )
    note = models.CharField(max_length=200, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-date', '-created_at']

    def __str__(self):
        return f"{self.kind} {self.quantity} {self.security.symbol} on {self.date}"

    def delete(self, *args, **kwargs):
        with db_transaction.atomic():
            # Lock and re-read the trade: two racing deletes of one trade must
            # not both go on to delete its cash leg. The leg comes from the
            # locked row, not from this possibly stale copy.
            stored = (
                InvestmentTransaction.objects.select_for_update()
                .select_related('cash_transaction')
                .filter(pk=self.pk)
                .first()
            )
            if stored is None:
                return 0, {}
            cash_leg = stored.cash_transaction
            result = super().delete(*args, **kwargs)
            if cash_leg is not None:
                # Transaction.delete() reverses the cash balance effect. Undoing
                # a trade is never refused because a fund pocket is short.
                cash_leg.allow_unassigned_short = True
                cash_leg.delete()
            return result
