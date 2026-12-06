from decimal import Decimal
from django.urls import reverse
from django.contrib.auth.models import User
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase
from accounts.models import Account
from transactions.models import Transaction
from .models import ReconciliationSession

class ReconciliationTests(APITestCase):
    def setUp(self):
        # Create a test user
        self.user = User.objects.create_user(username='user1', password='password123')
        
        # Create a test account
        self.account = Account.objects.create(
            name='Checking Account',
            balance=Decimal('100.00'),
            currency='USD',
            account_type='checking',
            user=self.user
        )

    def test_reconciliation_close_no_variance(self):
        """
        Closing a session with no variance should not create an adjustment transaction
        and the account balance should remain the same.
        """
        # Create a transaction within the period
        Transaction.objects.create(
            account=self.account,
            transaction_type='income',
            amount=Decimal('50.00'),
            category='Salary',
            transaction_date=timezone.localdate()
        )
        self.account.refresh_from_db()
        self.assertEqual(self.account.balance, Decimal('150.00'))

        # Create the reconciliation session
        session = ReconciliationSession.objects.create(
            account=self.account,
            period_start=timezone.localdate() - timezone.timedelta(days=1),
            opening_balance=Decimal('100.00')
        )

        # Expected balance should be 100 + 50 = 150
        self.client.force_authenticate(user=self.user)
        url = reverse('reconciliation-close', kwargs={'pk': session.id})
        data = {'actual_balance': '150.00'}
        response = self.client.post(url, data, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        # Check session attributes
        session.refresh_from_db()
        self.assertEqual(session.status, 'closed')
        self.assertEqual(session.expected_balance, Decimal('150.00'))
        self.assertEqual(session.actual_balance, Decimal('150.00'))
        self.assertEqual(session.variance, Decimal('0.00'))

        # Check that no adjustment transaction was created
        self.assertFalse(Transaction.objects.filter(is_adjustment=True).exists())

        # Check account balance
        self.account.refresh_from_db()
        self.assertEqual(self.account.balance, Decimal('150.00'))

    def test_reconciliation_close_with_variance(self):
        """
        Closing a session with a variance should create an adjustment transaction
        and adjust the account balance correctly.
        """
        # Create the reconciliation session starting at 100.00
        session = ReconciliationSession.objects.create(
            account=self.account,
            period_start=timezone.localdate() - timezone.timedelta(days=1),
            opening_balance=Decimal('100.00')
        )

        # Expected balance is 100.00 (no transactions logged).
        # We specify actual balance is 120.00 (variance is +20.00).
        self.client.force_authenticate(user=self.user)
        url = reverse('reconciliation-close', kwargs={'pk': session.id})
        data = {'actual_balance': '120.00'}
        response = self.client.post(url, data, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        # Check session attributes
        session.refresh_from_db()
        self.assertEqual(session.status, 'closed')
        self.assertEqual(session.expected_balance, Decimal('100.00'))
        self.assertEqual(session.actual_balance, Decimal('120.00'))
        self.assertEqual(session.variance, Decimal('20.00'))

        # Check that an adjustment transaction was created
        adjustment = Transaction.objects.get(is_adjustment=True)
        self.assertEqual(adjustment.transaction_type, 'income')
        self.assertEqual(adjustment.amount, Decimal('20.00'))
        self.assertEqual(adjustment.category, 'Reconciliation Adjustment')

        # Check that the account balance is exactly 120.00 (no double-adjustment!)
        self.account.refresh_from_db()
        self.assertEqual(self.account.balance, Decimal('120.00'))

    def test_reconciliation_close_marks_pending_as_cleared(self):
        """
        Closing a session should bulk-update all 'pending' transactions inside the
        period to 'cleared'.  This is the invariant that was silently broken when
        migration 0006 replaced the status vocabulary without updating
        reconciliation/models.py.
        """
        today = timezone.localdate()
        period_start = today - timezone.timedelta(days=5)

        # Create two pending transactions inside the period
        tx1 = Transaction.objects.create(
            account=self.account,
            transaction_type='income',
            amount=Decimal('30.00'),
            category='Salary',
            transaction_date=period_start + timezone.timedelta(days=1),
            reconciliation_status='pending',
        )
        tx2 = Transaction.objects.create(
            account=self.account,
            transaction_type='expense',
            amount=Decimal('10.00'),
            category='Coffee',
            transaction_date=period_start + timezone.timedelta(days=2),
            reconciliation_status='pending',
        )
        self.account.refresh_from_db()
        # balance: 100 + 30 - 10 = 120

        session = ReconciliationSession.objects.create(
            account=self.account,
            period_start=period_start,
            opening_balance=Decimal('100.00'),
        )

        self.client.force_authenticate(user=self.user)
        url = reverse('reconciliation-close', kwargs={'pk': session.id})
        # actual matches expected (120) → no variance → no adjustment tx
        response = self.client.post(url, {'actual_balance': '120.00'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        tx1.refresh_from_db()
        tx2.refresh_from_db()
        self.assertEqual(tx1.reconciliation_status, 'cleared')
        self.assertEqual(tx2.reconciliation_status, 'cleared')

    def test_reconciliation_close_adjustment_has_adjusted_status(self):
        """
        The auto-generated adjustment transaction must carry
        reconciliation_status='adjusted' — not any other value.
        """
        session = ReconciliationSession.objects.create(
            account=self.account,
            period_start=timezone.localdate() - timezone.timedelta(days=1),
            opening_balance=Decimal('100.00'),
        )

        self.client.force_authenticate(user=self.user)
        url = reverse('reconciliation-close', kwargs={'pk': session.id})
        # variance = 130 - 100 = +30
        response = self.client.post(url, {'actual_balance': '130.00'}, format='json')
        self.assertEqual(response.status_code, status.HTTP_200_OK)

        adjustment = Transaction.objects.get(is_adjustment=True)
        self.assertEqual(adjustment.reconciliation_status, 'adjusted')
        self.assertEqual(adjustment.amount, Decimal('30.00'))
        self.assertEqual(adjustment.transaction_type, 'income')



class ReconciliationSessionRuleTests(APITestCase):
    """Regressions for issues once listed in docs/known-issues.md."""

    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.account = Account.objects.create(user=self.user, name='Wallet', account_type='cash',
                                              balance=Decimal('100.00'), opening_balance=Decimal('100.00'))
        self.client.force_authenticate(user=self.user)
        self.list_url = reverse('reconciliation-list')
        self.today = timezone.localdate()

    def open(self, **data):
        data.setdefault('account', self.account.id)
        data.setdefault('period_start', (self.today - timezone.timedelta(days=10)).isoformat())
        data.setdefault('opening_balance', '100.00')
        return self.client.post(self.list_url, data, format='json')

    def detail(self, session_id):
        return reverse('reconciliation-detail', kwargs={'pk': session_id})

    def close(self, session_id, actual):
        url = reverse('reconciliation-close', kwargs={'pk': session_id})
        return self.client.post(url, {'actual_balance': actual}, format='json')

    def test_close_keeps_the_chosen_period_end(self):
        end = self.today - timezone.timedelta(days=3)
        Transaction.objects.create(account=self.account, transaction_type='expense', amount=Decimal('10.00'),
                                   transaction_date=end - timezone.timedelta(days=1))
        after = Transaction.objects.create(account=self.account, transaction_type='expense',
                                           amount=Decimal('25.00'), transaction_date=self.today)
        session_id = self.open(period_end=end.isoformat()).data['id']

        r = self.close(session_id, '90.00')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(r.data['period_end'], end.isoformat())
        # Only the row inside the period counts: 100 - 10, so no variance.
        self.assertEqual((r.data['expected_balance'], r.data['variance']), ('90.00', '0.00'))
        self.assertFalse(Transaction.objects.filter(is_adjustment=True).exists())
        after.refresh_from_db()
        self.assertEqual(after.reconciliation_status, 'pending')

    def test_adjustment_is_dated_at_the_period_end(self):
        end = self.today - timezone.timedelta(days=3)
        session_id = self.open(period_end=end.isoformat()).data['id']
        self.close(session_id, '95.00')
        self.assertEqual(Transaction.objects.get(is_adjustment=True).transaction_date, end)

    def test_an_account_has_at_most_one_open_session(self):
        self.assertEqual(self.open().status_code, status.HTTP_201_CREATED)
        r = self.open()
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('account', r.data)
        self.assertEqual(ReconciliationSession.objects.count(), 1)

        # Once it's closed, the next one can start, after the closed period.
        self.close(ReconciliationSession.objects.get().id, '100.00')
        tomorrow = self.today + timezone.timedelta(days=1)
        self.assertEqual(self.open(period_start=tomorrow.isoformat()).status_code, status.HTTP_201_CREATED)

    def test_a_session_cannot_move_onto_an_account_with_an_open_one(self):
        other = Account.objects.create(user=self.user, name='Bank', account_type='savings')
        self.open()
        moving = self.open(account=other.id).data['id']
        r = self.client.patch(self.detail(moving), {'account': str(self.account.id)}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        # Editing its own account in place is fine.
        r = self.client.patch(self.detail(moving), {'opening_balance': '120.00'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK)

    def test_closed_sessions_are_read_only(self):
        session_id = self.open().data['id']
        self.close(session_id, '110.00')
        url = self.detail(session_id)

        r = self.client.patch(url, {'opening_balance': '0.00'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIsInstance(r.data['detail'], str)
        self.assertEqual(self.client.delete(url).status_code, status.HTTP_400_BAD_REQUEST)

        session = ReconciliationSession.objects.get(pk=session_id)
        self.assertEqual((session.opening_balance, session.variance), (Decimal('100.00'), Decimal('10.00')))

    def test_open_sessions_can_be_discarded(self):
        session_id = self.open().data['id']
        self.assertEqual(self.client.delete(self.detail(session_id)).status_code, status.HTTP_204_NO_CONTENT)

    def test_closing_twice_books_one_adjustment(self):
        session = ReconciliationSession.objects.get(pk=self.open().data['id'])
        stale = ReconciliationSession.objects.get(pk=session.pk)
        session.close(Decimal('110.00'))
        # A second request that loaded the session before the first committed.
        from .models import AlreadyClosedError
        with self.assertRaises(AlreadyClosedError):
            stale.close(Decimal('110.00'))
        self.assertEqual(Transaction.objects.filter(is_adjustment=True).count(), 1)
        self.assertEqual(self.close(session.id, '110.00').status_code, status.HTTP_400_BAD_REQUEST)

    def test_only_ledger_accounts_and_own_accounts_can_be_reconciled(self):
        house = Account.objects.create(user=self.user, name='House', account_type='property')
        theirs = Account.objects.create(user=User.objects.create_user(username='o', password='p'),
                                        name='Theirs', account_type='cash')
        for account in (house, theirs):
            r = self.open(account=account.id)
            self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
            self.assertIn('account', r.data)

    def test_period_cannot_end_before_it_starts(self):
        r = self.open(period_start=self.today.isoformat(),
                      period_end=(self.today - timezone.timedelta(days=1)).isoformat())
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('period_end', r.data)
