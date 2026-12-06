"""
Funds: named pockets that split one account's balance.

Funds are a labelling layer on the ledger. Account.balance stays the single
source of truth (only Transaction.save()/delete() move it); funds only say how
it is divided. The part that is in no fund, Unassigned, is never stored: it is
always account balance - sum(fund balances).

Every change to a pocket is a FundAllocation row, an append-only ledger.
Fund.balance is a cached sum of its rows, written only by funds.services under
the account's row lock. The invariants (see funds.integrity) are:

  * funds + Unassigned = account balance (holds by construction: U is derived)
  * every fund >= 0, Unassigned >= 0
  * each fund's balance = the sum of its allocations
  * a move's rows sum to zero; a transaction's live rows sum to its amount
  * an archived fund holds zero
"""
import uuid

from django.conf import settings
from django.core.serializers.json import DjangoJSONEncoder
from django.db import models
from django.db.models.functions import Lower

from accounts.models import Account
from .errors import AppendOnlyError


class Fund(models.Model):
    # The palette the Funds page draws from.
    COLOR_CHOICES = [
        ('green', 'Green'),
        ('blue', 'Blue'),
        ('orange', 'Orange'),
        ('purple', 'Purple'),
        ('pink', 'Pink'),
        ('olive', 'Olive'),
        ('gold', 'Gold'),
    ]
    STATUS_CHOICES = [
        ('active', 'Active'),
        ('archived', 'Archived'),
    ]
    NAME_MAX_LENGTH = 40

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    # Never changes after creation: a fund's amounts are in its account's
    # currency and its history is that account's history. CASCADE only reaches
    # a fund with no allocations; one with history is protected through
    # FundAllocation.fund, so an account whose funds were used can't be deleted.
    account = models.ForeignKey(Account, on_delete=models.CASCADE, related_name='funds')
    name = models.CharField(max_length=NAME_MAX_LENGTH)
    color = models.CharField(max_length=10, choices=COLOR_CHOICES, default='green')
    # Cached sum of this fund's allocations. Written only by funds.services;
    # `verify_balances` checks it against the rows.
    balance = models.DecimalField(max_digits=12, decimal_places=2, default=0)
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default='active')
    sort_order = models.PositiveIntegerField(default=0)
    created_at = models.DateTimeField(auto_now_add=True)
    updated_at = models.DateTimeField(auto_now=True)
    archived_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['sort_order', 'created_at']
        constraints = [
            models.CheckConstraint(condition=models.Q(balance__gte=0), name='fund_balance_not_negative'),
            models.CheckConstraint(
                condition=models.Q(status='active') | models.Q(balance=0),
                name='archived_fund_holds_zero',
            ),
            # Names are unique per account among active funds only, so a name
            # can be reused after its fund is archived.
            models.UniqueConstraint(
                Lower('name'), 'account',
                condition=models.Q(status='active'),
                name='unique_active_fund_name_per_account',
            ),
        ]

    def __str__(self):
        return f'{self.name} ({self.account.name})'

    @property
    def is_active(self):
        return self.status == 'active'


class FundAllocationQuerySet(models.QuerySet):
    """
    Fund allocations are append-only: a mistake is undone by a new correction
    row, never by editing or deleting history. The one update allowed is
    clearing `transaction`, which Django's Collector does when a transaction
    is deleted (on_delete=SET_NULL); the row itself stays.
    """

    def update(self, **kwargs):
        if set(kwargs) - {'transaction', 'transaction_id'}:
            raise AppendOnlyError('Fund allocations are append-only. Write a correction row instead.')
        return super().update(**kwargs)

    def delete(self):
        raise AppendOnlyError('Fund allocations are append-only and cannot be deleted.')

    def bulk_update(self, objs, fields, *args, **kwargs):
        raise AppendOnlyError('Fund allocations are append-only. Write a correction row instead.')

    def purge_account_history(self, account):
        """
        Remove every allocation of `account`, for Account.delete() only.

        Append-only protects the history of an account that still exists: its
        rows explain its pockets. When the account itself is deleted (with the
        transactions those rows explain), the history goes with it, as ACC-07
        promises. Without this, any fund ever started (even an archived one
        that held nothing) made the account impossible to delete.

        One raw DELETE: the Collector would refuse on the PROTECT links
        (`reverses`, `fund`), which all point inside the set being removed.
        """
        return self.filter(account=account)._raw_delete(self.db)


class FundAllocation(models.Model):
    """
    One signed amount added to (+) or taken from (-) one pocket: a fund, or
    Unassigned when `fund` is null.

    kind:
      * transaction: part of a withdrawal or deposit; it moved the account balance
      * move:        half of a reallocation between pockets; the balance is unchanged
      * opening:     the balance the account had when funds started, on Unassigned
      * correction:  cancels an earlier row (an edited or deleted transaction,
                     `reverses` points at it) or records a balance change made
                     outside the fund-aware code (a balance repair)

    Rows with a null fund are Unassigned's history for the ledger view; the
    live Unassigned figure is always the derived one.
    """
    KIND_CHOICES = [
        ('transaction', 'Transaction'),
        ('move', 'Move'),
        ('opening', 'Opening'),
        ('correction', 'Correction'),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    # PROTECT: an account or fund with fund history can't be hard-deleted, so
    # the history can't vanish while the pockets it explains remain. Deleting
    # the whole account removes it first (purge_account_history).
    account = models.ForeignKey(Account, on_delete=models.PROTECT, related_name='fund_allocations')
    fund = models.ForeignKey(
        Fund, on_delete=models.PROTECT, null=True, blank=True, related_name='allocations',
    )
    amount = models.DecimalField(max_digits=12, decimal_places=2)
    kind = models.CharField(max_length=12, choices=KIND_CHOICES)
    # SET_NULL: deleting a transaction keeps its allocation rows (they are
    # history), and the correction rows written by the delete cancel them.
    transaction = models.ForeignKey(
        'transactions.Transaction', on_delete=models.SET_NULL, null=True, blank=True,
        related_name='fund_allocations',
    )
    # Set on a correction that cancels this earlier row. A row with a
    # `reversed_by` is no longer live for its transaction.
    reverses = models.OneToOneField(
        'self', on_delete=models.PROTECT, null=True, blank=True, related_name='reversed_by',
    )
    # Ties the rows of one action together: both halves of a move, every part
    # of a split deposit.
    group_id = models.UUIDField(default=uuid.uuid4, db_index=True)
    # Write order on the account: 1, 2, 3... assigned under the account lock,
    # so the ledger and "Fund after" read in exactly the order rows were
    # written, even when several share a timestamp.
    seq = models.PositiveBigIntegerField()
    # The pocket's balance right after this row (Unassigned's for a null fund).
    balance_after = models.DecimalField(max_digits=12, decimal_places=2)
    note = models.CharField(max_length=200, blank=True, default='')
    created_at = models.DateTimeField(auto_now_add=True)

    objects = FundAllocationQuerySet.as_manager()

    class Meta:
        ordering = ['account', 'seq']
        constraints = [
            models.CheckConstraint(condition=~models.Q(amount=0), name='fund_allocation_not_zero'),
            # Also the (account, write order) index the ledger reads by.
            models.UniqueConstraint(fields=['account', 'seq'], name='unique_fund_allocation_seq'),
        ]
        indexes = [
            models.Index(fields=['fund', 'seq'], name='fundalloc_fund_seq'),
            models.Index(fields=['account', 'created_at'], name='fundalloc_account_created'),
        ]

    def __str__(self):
        pocket = self.fund.name if self.fund_id else 'Unassigned'
        return f'{pocket} {self.amount:+} ({self.kind})'

    def save(self, *args, **kwargs):
        if not self._state.adding:
            raise AppendOnlyError('Fund allocations are append-only. Write a correction row instead.')
        return super().save(*args, **kwargs)

    def delete(self, *args, **kwargs):
        raise AppendOnlyError('Fund allocations are append-only and cannot be deleted.')


class IdempotencyRecord(models.Model):
    """
    A client-generated request id, stored with the response of the write it
    made, so a double click or a retry of the same save is answered with the
    first result instead of spending twice. Written in the same database
    transaction as the write: if the write fails, the id is free to retry.
    """
    user = models.ForeignKey(settings.AUTH_USER_MODEL, on_delete=models.CASCADE, related_name='+')
    key = models.UUIDField()
    # Which action the id was used for; reusing an id for another action is refused.
    scope = models.CharField(max_length=50)
    status_code = models.PositiveSmallIntegerField(null=True, blank=True)
    response = models.JSONField(null=True, blank=True, encoder=DjangoJSONEncoder)
    created_at = models.DateTimeField(auto_now_add=True)

    class Meta:
        constraints = [
            models.UniqueConstraint(fields=['user', 'key'], name='unique_request_id_per_user'),
        ]

    def __str__(self):
        return f'{self.scope} {self.key}'
