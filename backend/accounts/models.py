import uuid
from decimal import Decimal
from django.db import models, transaction
from django.contrib.auth.models import User
from django.core.validators import RegexValidator
from django.utils import timezone


# ISO 4217 codes are exactly three upper-case letters. We don't ship a full
# currency table: any well-formed code is accepted, and the FX app refuses to
# convert a code it has no rate for, which is the check that actually matters.
iso_currency_validator = RegexValidator(
    regex=r'^[A-Z]{3}$',
    message='Currency must be a three-letter ISO 4217 code, e.g. PHP or USD.',
)


class Account(models.Model):
    ACCOUNT_TYPE_CHOICES = [
        ('cash', 'Cash'),
        ('checking', 'Checking'),
        ('savings', 'Savings'),
        ('credit', 'Credit Card'),
        ('ewallet', 'E-Wallet'),
        ('loan', 'Loan'),
        ('investment', 'Investment'),
        ('property', 'Property'),
        ('vehicle', 'Vehicle'),
        ('other_asset', 'Other Asset'),
    ]

    # Classification and valuation mode are DERIVED from account_type rather
    # than stored, so they can never disagree with it.
    LIABILITY_TYPES = frozenset({'credit', 'loan'})
    # Valued by hand through ValuationEntry rows (a house, a car).
    MANUAL_TYPES = frozenset({'property', 'vehicle', 'other_asset'})
    # Valued at market from investment holdings (see the investments app).
    MARKET_TYPES = frozenset({'investment'})
    # Types whose balance can be split into funds (see the funds app). Only
    # cash-like accounts: a credit card or loan balance is money owed, and an
    # investment or property value isn't spendable cash.
    FUND_TYPES = frozenset({'savings', 'checking', 'ewallet', 'cash'})

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    # Every account must have an owner: ownership is the only thing scoping one
    # user's ledger from another's (see AccountViewSet.get_queryset). A nullable
    # owner would let an ownerless, unreachable row exist in the DB.
    user = models.ForeignKey(
        User,
        on_delete=models.CASCADE,
        related_name='accounts',
    )
    name = models.CharField(max_length=100)
    # Derived state: opening_balance + signed sum of transactions. Maintained
    # only by Transaction.save()/delete(); `verify_balances` checks and repairs it.
    balance = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    # The balance the account had on `opened_on`, before any recorded
    # transaction. Stored (not just applied once) so the balance can be rebuilt
    # and so history can be drawn from a known starting point.
    opening_balance = models.DecimalField(max_digits=12, decimal_places=2, default=Decimal('0.00'))
    opened_on = models.DateField(default=timezone.localdate)
    # Every amount on this account (its transactions, balance and valuations)
    # is in this currency. Cannot change once the account has activity.
    currency = models.CharField(max_length=3, default='PHP', validators=[iso_currency_validator])
    account_type = models.CharField(
        max_length=20,
        choices=ACCOUNT_TYPE_CHOICES,
        default='cash'
    )
    color = models.CharField(max_length=50, blank=True, default='green')
    icon = models.CharField(max_length=50, blank=True, default='account_balance')
    # Set the first time a fund is created on the account, and never cleared:
    # from then on every balance change also writes a fund allocation, so the
    # funds and Unassigned keep adding up to `balance`. Accounts that never use
    # funds skip all fund work (funds.services.sync_transaction).
    funds_enabled = models.BooleanField(default=False)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    class Meta:
        ordering = ['name']

    def __str__(self):
        return f"{self.name} ({self.get_account_type_display()})"

    @staticmethod
    def classification_for(account_type):
        return 'liability' if account_type in Account.LIABILITY_TYPES else 'asset'

    @staticmethod
    def valuation_mode_for(account_type):
        if account_type in Account.MANUAL_TYPES:
            return 'manual'
        if account_type in Account.MARKET_TYPES:
            return 'market'
        return 'ledger'

    @property
    def classification(self):
        """'asset' or 'liability'. Liability balances are stored signed (negative = owed)."""
        return self.classification_for(self.account_type)

    @property
    def is_liability(self):
        return self.classification == 'liability'

    @property
    def valuation_mode(self):
        """'ledger' (balance from transactions), 'manual' (ValuationEntry) or 'market' (holdings)."""
        return self.valuation_mode_for(self.account_type)

    @property
    def funds_eligible(self):
        return self.account_type in self.FUND_TYPES

    def has_active_funds(self):
        return self.funds.filter(status='active').exists()

    def delete(self, *args, **kwargs):
        # Deleting an investment account keeps its trades' cash legs on the
        # cash accounts that paid or received the money. That money really
        # moved: the bank statement still shows it, and a closed
        # reconciliation of that account may include it. Reversing the legs
        # (what deleting each trade does) silently rewrote another account's
        # balance and history. The cascade removes the trades through Django's
        # Collector, which leaves the legs alone (cash_transaction is
        # SET_NULL from the trade's side); each leg stays a trade leg, so it
        # still isn't income or spending, and the person can delete it on its
        # own (an orphaned trade leg). Its description is filled in first,
        # since the trade that explained it is going.
        from funds.models import FundAllocation
        from transactions.models import Transaction

        with transaction.atomic():
            # Transfers with this account: the other side stays on its
            # account (the money really moved there or from there) as an
            # orphaned transfer leg, still not income or spending, and
            # deletable on its own. Say which account it was.
            groups = (
                self.transactions.exclude(transfer_group__isnull=True)
                .exclude(transfer_role='trade')
                .values_list('transfer_group', flat=True)
            )
            for leg in Transaction.objects.filter(transfer_group__in=list(groups)).exclude(account=self):
                Transaction.objects.filter(pk=leg.pk).update(
                    description=f'{leg.description or "Transfer"} ({self.name}, account deleted)'
                )
            # The fund history explains this account's pockets only. It goes
            # with the account, like the transactions it explains (ACC-07).
            FundAllocation.objects.purge_account_history(self)
            for trade in self.investment_transactions.select_related('security').exclude(
                cash_transaction__isnull=True
            ):
                if trade.kind == 'dividend':
                    what = f'Dividend {trade.security.symbol}'
                else:
                    what = (
                        f'{trade.get_kind_display()} {format(trade.quantity.normalize(), "f")} '
                        f'{trade.security.symbol} at {format(trade.price.normalize(), "f")}'
                    )
                # Only the description changes, not the money, so neither the
                # balance nor a closed reconciliation is touched.
                Transaction.objects.filter(pk=trade.cash_transaction_id).update(
                    description=f'{what} in {self.name} (account deleted)'
                )
            return super().delete(*args, **kwargs)

    def has_activity(self):
        return (
            self.transactions.exists()
            or self.valuations.exists()
            or self.investment_transactions.exists()
        )

    @property
    def verification_instruction(self):
        instructions = {
            'cash': 'Count your wallet.',
            'checking': 'Check your bank statement.',
            'savings': 'Check your bank statement.',
            'credit': 'Check your latest credit card statement.',
            'ewallet': f'Open your {self.name} app and check your balance.',
            'loan': 'Check your latest loan statement.',
        }
        return instructions.get(self.account_type, 'Check your account balance.')


class ValuationEntry(models.Model):
    """
    A hand-typed value for a manually valued account (property, vehicle) on a
    date. The account's value on any date is the latest entry on or before it.
    """
    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    account = models.ForeignKey(Account, on_delete=models.CASCADE, related_name='valuations')
    date = models.DateField()
    # In the account's currency.
    value = models.DecimalField(max_digits=14, decimal_places=2)
    note = models.CharField(max_length=200, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        ordering = ['-date']
        constraints = [
            models.UniqueConstraint(fields=['account', 'date'], name='unique_valuation_per_account_date'),
        ]

    def __str__(self):
        return f"{self.account.name} = {self.value} on {self.date}"
