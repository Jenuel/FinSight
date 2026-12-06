import uuid
from decimal import Decimal
from django.db import models, transaction
from django.core.validators import MinValueValidator
from django.utils import timezone
from accounts.models import Account


# Fields whose change moves Account.balance. Writing any of them in bulk would
# bypass Transaction.save()/delete(), which are the only code allowed to keep
# the stored balance in step with the transactions behind it.
BALANCE_FIELDS = frozenset({'amount', 'transaction_type', 'account', 'account_id'})


class LedgerBypassError(Exception):
    """Raised when code tries to change ledger rows without moving balances."""


class TransactionQuerySet(models.QuerySet):
    """
    Blocks the ORM paths that skip Transaction.save()/delete().

    `update()` is still allowed for fields that don't touch the balance (the
    reconciliation close bulk-clears `reconciliation_status`, for example).
    Account and user deletion cascade through Django's Collector, which does
    not call these methods, so deleting a whole account still works.
    """

    def update(self, **kwargs):
        touched = BALANCE_FIELDS.intersection(kwargs)
        if touched:
            raise LedgerBypassError(
                f'Bulk update of {sorted(touched)} would desync account balances. '
                'Save each transaction instead.'
            )
        return super().update(**kwargs)

    def delete(self):
        raise LedgerBypassError(
            'Bulk delete would desync account balances. Delete each transaction instead.'
        )

    def bulk_create(self, *args, **kwargs):
        raise LedgerBypassError(
            'bulk_create skips balance updates. Create each transaction instead.'
        )

    def bulk_update(self, objs, fields, *args, **kwargs):
        touched = BALANCE_FIELDS.intersection(fields)
        if touched:
            raise LedgerBypassError(
                f'bulk_update of {sorted(touched)} would desync account balances.'
            )
        return super().bulk_update(objs, fields, *args, **kwargs)


class Transaction(models.Model):
    TRANSACTION_TYPE_CHOICES = [
        ('income', 'Income'),
        ('expense', 'Expense'),
    ]

    ENTRY_TYPE_CHOICES = [
        ('exact', 'Exact'),
        ('estimated', 'Estimated'),
        ('manual', 'Manual'),
    ]

    # A transfer is two (or three) linked rows sharing `transfer_group`: money
    # leaving one account (`out`, an expense row), arriving in another (`in`, an
    # income row), and an optional `fee` (an expense that IS real spending).
    # `trade` marks the cash leg of an investment buy or sell. Rows with role
    # out/in/trade move balances but are not income or spending.
    TRANSFER_ROLE_CHOICES = [
        ('out', 'Transfer out'),
        ('in', 'Transfer in'),
        ('fee', 'Transfer fee'),
        ('trade', 'Investment trade'),
    ]
    NON_CASHFLOW_ROLES = frozenset({'out', 'in', 'trade'})

    RECONCILIATION_STATUS_CHOICES = [
        ('pending',  'Pending'),
        ('cleared',  'Cleared'),
        ('adjusted', 'Adjusted'),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    account = models.ForeignKey(
        Account,
        on_delete=models.CASCADE,
        related_name='transactions'
    )
    transaction_type = models.CharField(max_length=10, choices=TRANSACTION_TYPE_CHOICES)
    amount = models.DecimalField(
        max_digits=12,
        decimal_places=2,
        validators=[MinValueValidator(Decimal('0.01'))]
    )
    category = models.CharField(max_length=100, default='Uncategorized')
    description = models.TextField(blank=True, null=True)
    transaction_date = models.DateField(default=timezone.localdate)

    # reconciliation fields
    entry_type = models.CharField(
        max_length=10, choices=ENTRY_TYPE_CHOICES, default='exact'
    )
    reconciliation_status = models.CharField(
        max_length=10, choices=RECONCILIATION_STATUS_CHOICES, default='pending'
    )
    reconciliation_session = models.ForeignKey(
        'reconciliation.ReconciliationSession',
        null=True,
        blank=True,
        on_delete=models.SET_NULL,
        related_name='transactions'
    )
    is_adjustment = models.BooleanField(default=False)
    is_backdated = models.BooleanField(default=False)

    transfer_group = models.UUIDField(null=True, blank=True, db_index=True)
    transfer_role = models.CharField(
        max_length=10, choices=TRANSFER_ROLE_CHOICES, null=True, blank=True
    )

    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)

    objects = TransactionQuerySet.as_manager()

    # Which fund pocket this write's money goes to or comes from: a
    # funds.services.FundPlan, set by the caller just before save(). Not a
    # column: the link lives on FundAllocation rows. None means "as before"
    # (Unassigned for a new row). Cleared by save().
    fund_plan = None

    class Meta:
        ordering = ['-transaction_date', '-created_at']

    def __str__(self):
        return f"{self.transaction_type.capitalize()}: {self.amount} ({self.category})"

    @property
    def is_cashflow(self):
        """False for transfer legs and trade legs, which are not income or spending."""
        return self.transfer_role not in self.NON_CASHFLOW_ROLES

    @property
    def is_orphaned_trade_leg(self):
        """
        True for a trade's cash leg whose investment transaction no longer
        exists. Normally a trade and its leg are deleted together, but legs
        could be stranded before Account.delete() learned to delete trades one
        at a time, and such a row has no trade left to delete it through.
        """
        if self.transfer_role != 'trade':
            return False
        # Reverse one-to-one: raises RelatedObjectDoesNotExist (an
        # AttributeError) when no trade points at this row.
        return getattr(self, 'investment_transaction', None) is None

    @property
    def signed_amount(self):
        amount = Decimal(str(self.amount))
        return amount if self.transaction_type == 'income' else -amount

    def save(self, *args, **kwargs):
        # Fund allocations follow every balance change, inside this same atomic
        # block and account lock, so funds + Unassigned can never drift from the
        # balance. Imported here: the funds app's models import this module.
        from funds.services import sync_transaction

        is_new = self._state.adding
        amount_decimal = Decimal(str(self.amount))
        plan, self.fund_plan = self.fund_plan, None

        with transaction.atomic():
            if is_new:
                account = Account.objects.select_for_update().get(pk=self.account_id)
                if self.transaction_type == 'income':
                    account.balance += amount_decimal
                else:
                    account.balance -= amount_decimal
                account.save(update_fields=['balance', 'updated_at'])
                # self.account is assigned AFTER super().save() so the in-memory
                # object only reflects committed DB state. If super().save() raises,
                # the atomic block rolls back the balance write and the object is
                # left in its original (pre-mutation) state.
                super().save(*args, **kwargs)
                try:
                    sync_transaction(self, account, removed=Decimal('0'), added=self.signed_amount, plan=plan)
                except Exception:
                    # Rolled back with the rest: let the object be saved again as new.
                    self._state.adding = True
                    raise
                self.account = account
            else:
                old = Transaction.objects.get(pk=self.pk)
                old_amount = Decimal(str(old.amount))

                if old.account_id != self.account_id:
                    account_ids = sorted([old.account_id, self.account_id])
                    accounts_map = {
                        acc.id: acc
                        for acc in Account.objects.select_for_update().filter(id__in=account_ids)
                    }
                    old_account = accounts_map[old.account_id]
                    new_account = accounts_map[self.account_id]

                    if old.transaction_type == 'income':
                        old_account.balance -= old_amount
                    else:
                        old_account.balance += old_amount
                    old_account.save(update_fields=['balance', 'updated_at'])

                    if self.transaction_type == 'income':
                        new_account.balance += amount_decimal
                    else:
                        new_account.balance -= amount_decimal
                    new_account.save(update_fields=['balance', 'updated_at'])
                    super().save(*args, **kwargs)
                    # Funds belong to one account: the old account's pockets
                    # give the money back, the new account's pockets take it.
                    sync_transaction(self, old_account, removed=old.signed_amount, added=Decimal('0'))
                    sync_transaction(self, new_account, removed=Decimal('0'), added=self.signed_amount, plan=plan)
                    self.account = new_account
                else:
                    account = Account.objects.select_for_update().get(pk=self.account_id)
                    if old.transaction_type == 'income':
                        account.balance -= old_amount
                    else:
                        account.balance += old_amount
                    if self.transaction_type == 'income':
                        account.balance += amount_decimal
                    else:
                        account.balance -= amount_decimal
                    account.save(update_fields=['balance', 'updated_at'])
                    super().save(*args, **kwargs)
                    sync_transaction(self, account, removed=old.signed_amount, added=self.signed_amount, plan=plan)
                    self.account = account

    def delete(self, *args, **kwargs):
        from funds.services import sync_transaction

        amount_decimal = Decimal(str(self.amount))
        with transaction.atomic():
            account = Account.objects.select_for_update().get(pk=self.account_id)
            if self.transaction_type == 'income':
                account.balance -= amount_decimal
            else:
                account.balance += amount_decimal
            account.save(update_fields=['balance', 'updated_at'])
            # Before the row goes: its pockets get their money back (or give
            # back a deposit), and the delete is refused if one would go negative.
            sync_transaction(self, account, removed=self.signed_amount, added=Decimal('0'), deleting=True)
            super().delete(*args, **kwargs)