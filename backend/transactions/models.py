import uuid
from datetime import date, timedelta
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


class ClosedPeriodError(Exception):
    """
    A write would change the balance inside a closed reconciliation period.

    A closed session records that the ledger matched the statement on its
    period end; adding, editing or deleting money in that period afterwards
    would make that record untrue and the next session's opening wrong. The
    way to change it is to reopen the session. config/exception_handler.py
    turns this into a 400 with a stable `code`.
    """
    code = 'period_reconciled'

    def __init__(self, account, session):
        self.session = session
        self.message = (
            f'{account.name} is reconciled from {session.period_start.isoformat()} to '
            f'{session.period_end.isoformat()}. Reopen that reconciliation to change entries in it.'
        )
        super().__init__(self.message)

    def as_dict(self):
        return {
            'detail': self.message,
            'code': self.code,
            'session': str(self.session.pk),
            'period_start': self.session.period_start.isoformat(),
            'period_end': self.session.period_end.isoformat(),
        }


class FutureDateError(Exception):
    """
    A transaction dated after the latest allowed day (see latest_entry_date).

    A future-dated row moved the stored balance at once while net worth
    "today" left it out, so the two "current" figures disagreed. Entries are
    recorded when they happen; scheduled entries are out of scope (decision 8).
    config/exception_handler.py turns this into a 400 with a stable `code`.
    """
    code = 'future_date'

    def __init__(self, on_date):
        self.on_date = on_date
        self.message = (
            f'{on_date.isoformat()} is in the future. Record an entry on or after the day it happens.'
        )
        super().__init__(self.message)

    def as_dict(self):
        return {'detail': self.message, 'code': self.code, 'date': self.on_date.isoformat()}


def latest_entry_date():
    """
    The latest day an entry may be dated: the server's today plus one day.
    The server's day is UTC, while the person's (Asia/Manila) can already be a
    day ahead, so one day of slack keeps "today" always allowed for them.
    """
    return timezone.localdate() + timedelta(days=1)


def refuse_future_date(on_date):
    """Raise FutureDateError if `on_date` is after latest_entry_date()."""
    if isinstance(on_date, str):
        on_date = date.fromisoformat(on_date)
    if on_date > latest_entry_date():
        raise FutureDateError(on_date)


def refuse_in_closed_period(account, on_date):
    """Raise ClosedPeriodError if a closed session of `account` covers `on_date`."""
    from reconciliation.models import ReconciliationSession

    if isinstance(on_date, str):
        on_date = date.fromisoformat(on_date)
    session = ReconciliationSession.objects.filter(
        account=account, status='closed', period_start__lte=on_date, period_end__gte=on_date,
    ).first()
    if session is not None:
        raise ClosedPeriodError(account, session)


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

    # Set by callers whose write records something that already happened: a
    # reconciliation adjustment, a trade's cash leg, undoing a trade or a
    # transfer. Such a write is never refused because a fund pocket is short;
    # Unassigned may go below zero instead (funds.services.sync_transaction).
    # Ordinary entries from the slip leave it False and keep the fund checks.
    allow_unassigned_short = False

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
        exists. Deleting a trade deletes its leg, but deleting the whole
        investment account keeps the legs on their cash accounts (the money
        really moved), and such a row has no trade left to delete it through.
        """
        if self.transfer_role != 'trade':
            return False
        # Reverse one-to-one: raises RelatedObjectDoesNotExist (an
        # AttributeError) when no trade points at this row.
        return getattr(self, 'investment_transaction', None) is None

    @property
    def is_orphaned_transfer_leg(self):
        """
        True for a transfer row (out, in or fee) with no side left on another
        account: the other account was deleted. With nothing to move money to
        or from, it can be deleted on its own; it still isn't income or
        spending, because the money really moved between the person's accounts.
        """
        if self.transfer_role not in ('out', 'in', 'fee') or self.transfer_group is None:
            return False
        return not (
            Transaction.objects.filter(transfer_group=self.transfer_group)
            .exclude(account_id=self.account_id).exists()
        )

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
                refuse_future_date(self.transaction_date)
                account = Account.objects.select_for_update().get(pk=self.account_id)
                refuse_in_closed_period(account, self.transaction_date)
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
                    sync_transaction(self, account, removed=Decimal('0'), added=self.signed_amount, plan=plan,
                                     allow_short=self.allow_unassigned_short)
                except Exception:
                    # Rolled back with the rest: let the object be saved again as new.
                    self._state.adding = True
                    raise
                self.account = account
            else:
                # The stored row, locked, not one read before the lock: two
                # edits racing on a stale copy would each reverse the same old
                # amount, and the balance would end up off by the difference.
                old, accounts_map = self._lock_stored_row(self.account_id)
                if old is None:
                    raise Transaction.DoesNotExist('This transaction was deleted.')
                old_amount = Decimal(str(old.amount))
                new_date = self.transaction_date
                if isinstance(new_date, str):
                    new_date = date.fromisoformat(new_date)
                if (old_amount, old.transaction_type, old.account_id, old.transaction_date) != (
                    amount_decimal, self.transaction_type, self.account_id, new_date,
                ):
                    # Money moving out of or into a closed period. A change to
                    # the description or category moves nothing, so it's fine.
                    refuse_in_closed_period(accounts_map[old.account_id], old.transaction_date)
                    refuse_in_closed_period(accounts_map[self.account_id], new_date)
                if new_date != old.transaction_date:
                    # Moving a row into the future. A row already there (from
                    # before this rule) can still be edited in place.
                    refuse_future_date(new_date)

                if old.account_id != self.account_id:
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
                    sync_transaction(self, old_account, removed=old.signed_amount, added=Decimal('0'),
                                     allow_short=self.allow_unassigned_short)
                    sync_transaction(self, new_account, removed=Decimal('0'), added=self.signed_amount, plan=plan,
                                     allow_short=self.allow_unassigned_short)
                    self.account = new_account
                else:
                    account = accounts_map[self.account_id]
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
                    sync_transaction(self, account, removed=old.signed_amount, added=self.signed_amount, plan=plan,
                                     allow_short=self.allow_unassigned_short)
                    self.account = account

    def _lock_stored_row(self, *account_ids):
        """
        Lock the accounts this row touches, then the row itself, and return
        (stored row, {account id: locked account}). The row is None when it no
        longer exists.

        Accounts are locked before the row, in id order, the way the other
        balance writes lock (fund moves, reconciliation close), so two writers
        can't each hold one lock while waiting for the other. The row's
        account is read unlocked first; if an edit moved the row to another
        account before the locks were taken, read and lock again. Once the
        row's current account is locked nobody can move the row, because a
        move has to lock that account too.
        """
        while True:
            current = (
                Transaction.objects.filter(pk=self.pk).values_list('account_id', flat=True).first()
            )
            if current is None:
                return None, {}
            ids = sorted({current, *account_ids})
            accounts = {
                acc.id: acc
                for acc in Account.objects.select_for_update().filter(id__in=ids).order_by('id')
            }
            row = Transaction.objects.select_for_update().filter(pk=self.pk).first()
            if row is None:
                return None, accounts
            if row.account_id in accounts:
                return row, accounts

    def delete(self, *args, **kwargs):
        from funds.services import sync_transaction

        with transaction.atomic():
            # Reverse what the stored row did, read under lock, not what this
            # in-memory copy says. A second (or racing) delete of the same row
            # would otherwise reverse its effect again after the first one had
            # removed it, and a stale copy would reverse an amount a later edit
            # had changed. A row that is already gone deletes nothing.
            stored, accounts = self._lock_stored_row()
            if stored is None:
                return 0, {}
            account = accounts[stored.account_id]
            refuse_in_closed_period(account, stored.transaction_date)
            amount_decimal = Decimal(str(stored.amount))
            if stored.transaction_type == 'income':
                account.balance -= amount_decimal
            else:
                account.balance += amount_decimal
            account.save(update_fields=['balance', 'updated_at'])
            # Before the row goes: its pockets get their money back (or give
            # back a deposit), and the delete is refused if one would go negative.
            sync_transaction(stored, account, removed=stored.signed_amount, added=Decimal('0'), deleting=True,
                             allow_short=self.allow_unassigned_short)
            return super().delete(*args, **kwargs)