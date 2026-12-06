import uuid
from decimal import Decimal
from django.db import models, transaction
from django.utils import timezone
from accounts.models import Account


class AlreadyClosedError(Exception):
    pass


class OverlapError(Exception):
    """The period shares days with a closed session of the same account."""


class ReopenError(Exception):
    """The session can't be reopened now; the message says why."""


class ReconciliationSession(models.Model):
    STATUS_CHOICES = [
        ('open', 'Open'),
        ('closed', 'Closed'),
    ]

    id = models.UUIDField(primary_key=True, default=uuid.uuid4, editable=False)
    account = models.ForeignKey(
        Account,
        on_delete=models.CASCADE,
        related_name='reconciliation_sessions'
    )
    period_start = models.DateField()
    period_end = models.DateField(null=True, blank=True)
    opening_balance = models.DecimalField(max_digits=12, decimal_places=2)
    expected_balance = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    actual_balance = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    variance = models.DecimalField(
        max_digits=12, decimal_places=2, null=True, blank=True
    )
    status = models.CharField(max_length=10, choices=STATUS_CHOICES, default='open')
    created_at = models.DateTimeField(auto_now_add=True)
    closed_at = models.DateTimeField(null=True, blank=True)

    class Meta:
        ordering = ['-created_at']

    def __str__(self):
        return f"{self.account.name} reconciliation ({self.period_start} to {self.period_end or 'open'})"

    @staticmethod
    def ledger_balance_before(account, day):
        """
        The account's ledger balance at the end of the day before `day`: its
        balance less every row dated `day` or later. Every row counts here,
        adjustments and backdated rows included, because this is what the
        ledger held when the period began. Exact only under the account's row
        lock, which both callers hold.

        This is a session's opening balance. It used to come from the client,
        which sent the last closed statement's balance whatever dates the new
        period had: after a skipped month that month's entries were counted
        once in the ledger and again in the adjustment the close booked.
        """
        from transactions.models import Transaction

        later = Transaction.objects.filter(account=account, transaction_date__gte=day)
        income = later.filter(transaction_type='income').aggregate(total=models.Sum('amount'))['total']
        expense = later.filter(transaction_type='expense').aggregate(total=models.Sum('amount'))['total']
        return account.balance - (income or Decimal('0')) + (expense or Decimal('0'))

    @classmethod
    def closed_overlapping(cls, account, start, end):
        """
        Closed sessions of `account` whose period shares a day with start..end
        (an open-ended period runs on indefinitely). Reconciling a day twice
        would book its variance twice: the earlier adjustment is left out of
        the expected balance, so the same difference comes back.
        """
        overlapping = cls.objects.filter(account=account, status='closed', period_end__gte=start)
        if end is not None:
            overlapping = overlapping.filter(period_start__lte=end)
        return overlapping

    def compute_expected_balance(self):
        """
        The ledger balance at the end of the period: the opening plus every
        row dated in the period. Every row counts, as in the opening: a
        back-dated row is real money the statement already shows, and an
        earlier adjustment is part of the balance. Leaving either out compared
        the statement with a figure that wasn't the ledger, so the adjustment
        then pushed the real balance away from the statement.
        """
        from transactions.models import Transaction

        transactions = Transaction.objects.filter(
            account=self.account,
            transaction_date__range=(self.period_start, self.period_end or timezone.localdate()),
        )

        total_income = transactions.filter(
            transaction_type='income'
        ).aggregate(
            total=models.Sum('amount')
        )['total'] or Decimal('0')

        total_expense = transactions.filter(
            transaction_type='expense'
        ).aggregate(
            total=models.Sum('amount')
        )['total'] or Decimal('0')

        return self.opening_balance + total_income - total_expense

    def close(self, actual_balance: Decimal):
        """
        Book the statement balance: compute the expected balance and variance,
        post an adjustment when they differ, and clear the period's rows.

        Raises AlreadyClosedError if another request closed the session first,
        and OverlapError if a closed session already covers part of the period.
        """
        from transactions.models import Transaction

        with transaction.atomic():
            # The account first, as every balance write locks it, then the
            # session. The account lock keeps the ledger still while the
            # opening and expected balances are read from it.
            account = Account.objects.select_for_update().get(pk=self.account_id)
            # Lock and re-read the row: two close requests racing past the
            # view's status check (a double-click) would otherwise both book an
            # adjustment.
            locked = ReconciliationSession.objects.select_for_update().get(pk=self.pk)
            if locked.status == 'closed':
                raise AlreadyClosedError('This reconciliation session is already closed.')
            # Read again now rather than trusting the value stored when the
            # session opened: a row logged, edited or deleted since then for a
            # day before the period has moved it.
            self.period_start = locked.period_start
            self.opening_balance = self.ledger_balance_before(account, self.period_start)
            # The period is the one the user chose, which is what the
            # reconcile page previews the variance against; only a session
            # opened without an end date runs to today. Moving a chosen end
            # date to today would count rows the user never compared with the
            # statement.
            self.period_end = locked.period_end or timezone.localdate()
            # The view refuses such a period when the session is saved; this
            # catches one made any other way (the admin, a script), since
            # closing it would book the overlap's variance a second time.
            done = self.closed_overlapping(account, self.period_start, self.period_end).first()
            if done is not None:
                raise OverlapError(
                    f'{account.name} is already reconciled from {done.period_start.isoformat()} '
                    f'to {done.period_end.isoformat()}.'
                )
            self.actual_balance = actual_balance
            self.expected_balance = self.compute_expected_balance()
            self.variance = actual_balance - self.expected_balance
            # The adjustment is booked while the session is still open: once it
            # is closed, its period refuses new rows (ClosedPeriodError).
            if self.variance != Decimal('0'):
                adjustment = Transaction(
                    account=account,
                    transaction_type='income' if self.variance > 0 else 'expense',
                    amount=abs(self.variance),
                    category='Reconciliation Adjustment',
                    description=f'Auto-adjustment from reconciliation session #{self.id}',
                    transaction_date=self.period_end,
                    entry_type='estimated',
                    reconciliation_session=self,
                    reconciliation_status='adjusted',
                    is_adjustment=True,
                )
                # The statement is a fact: a short fund pocket must not stop
                # it being recorded. Unassigned takes it and may go below zero.
                adjustment.allow_unassigned_short = True
                adjustment.save()

            Transaction.objects.filter(
                account=account,
                transaction_date__range=(self.period_start, self.period_end),
                reconciliation_status='pending',
                is_adjustment=False,
            ).update(reconciliation_status='cleared')
            self.status = 'closed'
            self.closed_at = timezone.now()
            self.save()

    def reopen(self):
        """
        Undo a close: delete the adjustment it booked, set the period's cleared
        rows back to pending and make the session open again, so its period
        can be changed and closed once more.

        Only an account's latest closed session can be reopened. A later
        session's opening was read from the ledger with this one's adjustment
        in it, so removing that adjustment would make the later record untrue.
        Raises ReopenError when the session can't be reopened.
        """
        from transactions.models import Transaction

        with transaction.atomic():
            # Same lock order as close(): the account, then the session.
            account = Account.objects.select_for_update().get(pk=self.account_id)
            locked = ReconciliationSession.objects.select_for_update().get(pk=self.pk)
            if locked.status != 'closed':
                raise ReopenError('This reconciliation session is already open.')
            if ReconciliationSession.objects.filter(account=account, status='open').exists():
                raise ReopenError(
                    f'{account.name} already has an open reconciliation. Close or discard it first.'
                )
            later = (
                ReconciliationSession.objects.filter(
                    account=account, status='closed', period_start__gt=locked.period_end,
                ).order_by('-period_start').first()
            )
            if later is not None:
                raise ReopenError(
                    f'Reopen the later reconciliation of {account.name} '
                    f'({later.period_start.isoformat()} to {later.period_end.isoformat()}) first.'
                )
            # Open first, so the period no longer refuses the adjustment's delete.
            locked.status = 'open'
            locked.closed_at = None
            locked.expected_balance = locked.actual_balance = locked.variance = None
            locked.save()
            for adjustment in Transaction.objects.filter(reconciliation_session=locked, is_adjustment=True):
                # Undoing a recorded fact, like booking it: never refused for funds.
                adjustment.allow_unassigned_short = True
                adjustment.delete()
            Transaction.objects.filter(
                account=account,
                transaction_date__range=(locked.period_start, locked.period_end),
                reconciliation_status='cleared',
                is_adjustment=False,
            ).update(reconciliation_status='pending')
            self.refresh_from_db()