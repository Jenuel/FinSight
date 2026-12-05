from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from django.utils import timezone
from rest_framework.test import APITestCase

from accounts.models import Account
from transactions.models import Transaction
from .models import ReconciliationSession


class AdjustmentStatusTests(APITestCase):
    """close() clears pending rows but never touches adjustment rows."""

    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.account = Account.objects.create(user=self.user, name='Wallet', account_type='cash',
                                              balance=D('100.00'), opening_balance=D('100.00'))
        self.client.force_authenticate(user=self.user)

    def close(self, actual, opening='100.00'):
        session = ReconciliationSession.objects.create(
            account=self.account,
            period_start=timezone.localdate() - timezone.timedelta(days=3),
            opening_balance=D(opening),
        )
        url = reverse('reconciliation-close', kwargs={'pk': session.id})
        return self.client.post(url, {'actual_balance': actual}, format='json')

    def test_adjustment_stays_adjusted_across_a_later_close(self):
        self.assertEqual(self.close('90.00').status_code, 200)
        adj = Transaction.objects.get(is_adjustment=True)
        self.assertEqual((adj.transaction_type, adj.amount, adj.reconciliation_status), ('expense', D('10.00'), 'adjusted'))

        # A pending adjustment row (e.g. hand-edited) must still not be swept to cleared.
        Transaction.objects.filter(pk=adj.pk).update(reconciliation_status='pending')
        self.assertEqual(self.close('90.00', opening='90.00').status_code, 200)
        adj.refresh_from_db()
        self.assertEqual(adj.reconciliation_status, 'pending')

        self.account.refresh_from_db()
        self.assertEqual(self.account.balance, D('90.00'))

    def test_variance_zero_writes_no_adjustment(self):
        self.assertEqual(self.close('100.00').status_code, 200)
        self.assertFalse(Transaction.objects.filter(is_adjustment=True).exists())
