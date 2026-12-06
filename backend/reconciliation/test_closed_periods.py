"""
A close makes the ledger match the statement (back-dated rows and earlier
adjustments included), and a closed period then stays as it was reconciled
until the session is reopened.
"""
from datetime import date
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from investments.models import Security
from transactions.models import Transaction
from .models import ReconciliationSession


class ClosedPeriodTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)
        self.account = Account.objects.create(
            user=self.user, name='BPI', account_type='savings',
            balance=D('10000.00'), opening_balance=D('10000.00'), opened_on=date(2025, 12, 1),
        )
        self.other = Account.objects.create(
            user=self.user, name='GCash', account_type='ewallet',
            balance=D('0.00'), opening_balance=D('0.00'), opened_on=date(2025, 12, 1),
        )

    # -- helpers ---------------------------------------------------------------

    def row(self, amount, on, **extra):
        return Transaction.objects.create(
            account=self.account, transaction_type='expense', amount=D(amount), transaction_date=on, **extra,
        )

    def post_row(self, amount, on, account=None):
        return self.client.post(reverse('transaction-list'), {
            'account': str((account or self.account).pk), 'transaction_type': 'expense', 'amount': amount,
            'category': 'Food', 'transaction_date': on,
        }, format='json')

    def detail(self, txn):
        return reverse('transaction-detail', kwargs={'pk': txn.pk})

    def reconcile(self, start, end, actual):
        r = self.client.post(reverse('reconciliation-list'), {
            'account': str(self.account.pk), 'period_start': start, 'period_end': end,
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = self.client.post(reverse('reconciliation-close', args=[r.data['id']]), {'actual_balance': actual}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        return r.data

    def reopen(self, session_id):
        return self.client.post(reverse('reconciliation-reopen', args=[session_id]))

    def balance(self):
        self.account.refresh_from_db()
        return self.account.balance

    def assertRefused(self, response):
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, getattr(response, 'data', None))
        self.assertEqual(response.data['code'], 'period_reconciled')
        self.assertIn('Reopen', response.data['detail'])

    # -- F-05: the close compares the statement with the real ledger ---------

    def test_a_backdated_row_counts_like_any_row(self):
        self.row('500.00', date(2026, 1, 10), is_backdated=True)
        jan = self.reconcile('2026-01-01', '2026-01-31', '9500.00')
        self.assertEqual((jan['expected_balance'], jan['variance']), ('9500.00', '0.00'))
        self.assertFalse(Transaction.objects.filter(is_adjustment=True).exists())
        self.assertEqual(self.balance(), D('9500.00'))

    def test_after_a_close_the_ledger_matches_the_statement(self):
        self.row('500.00', date(2026, 1, 10), is_backdated=True)
        self.row('120.00', date(2026, 1, 12))
        self.reconcile('2026-01-01', '2026-01-31', '9300.00')  # 80 unexplained
        self.assertEqual(self.balance(), D('9300.00'))

    # -- F-06: a closed period is locked --------------------------------------

    def test_money_in_a_closed_period_cannot_change(self):
        jan_row = self.row('1000.00', date(2026, 1, 10))
        self.reconcile('2026-01-01', '2026-01-31', '8800.00')  # books -200
        adjustment = Transaction.objects.get(is_adjustment=True)
        before = self.balance()

        self.assertRefused(self.client.patch(self.detail(jan_row), {'amount': '50.00'}, format='json'))
        self.assertRefused(self.client.patch(self.detail(jan_row), {'transaction_date': '2026-02-02'}, format='json'))
        self.assertRefused(self.client.delete(self.detail(jan_row)))
        self.assertRefused(self.client.delete(self.detail(adjustment)))
        self.assertRefused(self.client.patch(self.detail(adjustment), {'amount': '1.00'}, format='json'))
        self.assertRefused(self.post_row('30.00', '2026-01-20'))
        self.assertEqual(self.balance(), before)
        self.assertEqual(Transaction.objects.count(), 2)

    def test_words_can_still_change_in_a_closed_period(self):
        jan_row = self.row('1000.00', date(2026, 1, 10))
        self.reconcile('2026-01-01', '2026-01-31', '9000.00')
        r = self.client.patch(self.detail(jan_row), {'description': 'Rent', 'category': 'Housing'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_rows_outside_the_period_are_free(self):
        self.reconcile('2026-01-01', '2026-01-31', '10000.00')
        r = self.post_row('30.00', '2026-02-01')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        feb = Transaction.objects.get(pk=r.data['id'])
        self.assertRefused(self.client.patch(self.detail(feb), {'transaction_date': '2026-01-31'}, format='json'))
        r = self.client.patch(self.detail(feb), {'amount': '40.00'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        # Another account's January is not this one's.
        self.assertEqual(self.post_row('5.00', '2026-01-15', account=self.other).status_code, status.HTTP_201_CREATED)

    def test_transfers_and_trades_into_a_closed_period_are_refused(self):
        self.reconcile('2026-01-01', '2026-01-31', '10000.00')
        r = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.other.pk), 'to_account': str(self.account.pk),
            'amount': '100.00', 'date': '2026-01-15',
        }, format='json')
        self.assertRefused(r)
        self.assertFalse(Transaction.objects.exists())

        broker = Account.objects.create(user=self.user, name='Broker', account_type='investment')
        vt = Security.objects.create(user=self.user, symbol='VT', currency='PHP')
        r = self.client.post(reverse('investment-transaction-list'), {
            'account': str(broker.pk), 'security': str(vt.pk), 'date': '2026-01-15',
            'kind': 'buy', 'quantity': '1', 'price': '100', 'cash_account': str(self.account.pk),
        }, format='json')
        self.assertRefused(r)
        self.assertFalse(broker.investment_transactions.exists())

    # -- reopen ----------------------------------------------------------------

    def test_reopen_undoes_the_close(self):
        jan_row = self.row('1000.00', date(2026, 1, 10))
        jan = self.reconcile('2026-01-01', '2026-01-31', '8800.00')
        self.assertEqual(self.balance(), D('8800.00'))

        r = self.reopen(jan['id'])
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual((r.data['status'], r.data['variance'], r.data['closed_at']), ('open', None, None))
        self.assertFalse(Transaction.objects.filter(is_adjustment=True).exists())
        self.assertEqual(self.balance(), D('9000.00'))
        jan_row.refresh_from_db()
        self.assertEqual(jan_row.reconciliation_status, 'pending')

        # The period can change again, and close again.
        r = self.client.patch(self.detail(jan_row), {'amount': '1200.00'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        r = self.client.post(reverse('reconciliation-close', args=[jan['id']]), {'actual_balance': '8800.00'}, format='json')
        self.assertEqual((r.data['variance'], r.data['status']), ('0.00', 'closed'))

    def test_only_the_latest_closed_session_reopens(self):
        jan = self.reconcile('2026-01-01', '2026-01-31', '10000.00')
        feb = self.reconcile('2026-02-01', '2026-02-28', '10000.00')
        r = self.reopen(jan['id'])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('2026-02-01', r.data['detail'])
        self.assertEqual(self.reopen(feb['id']).status_code, status.HTTP_200_OK)
        # Now February is open, so January can't reopen until it's closed or discarded.
        self.assertEqual(self.reopen(jan['id']).status_code, status.HTTP_400_BAD_REQUEST)
        self.client.delete(reverse('reconciliation-detail', args=[feb['id']]))
        self.assertEqual(self.reopen(jan['id']).status_code, status.HTTP_200_OK)

    def test_an_open_session_cannot_reopen(self):
        r = self.client.post(reverse('reconciliation-list'), {
            'account': str(self.account.pk), 'period_start': '2026-01-01', 'period_end': '2026-01-31',
        }, format='json')
        r = self.reopen(r.data['id'])
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(ReconciliationSession.objects.get().status, 'open')
