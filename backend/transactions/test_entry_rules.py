"""Entries are dated when they happen: no future dates."""
from datetime import date, timedelta
from decimal import Decimal as D
from unittest import mock

from django.contrib.auth.models import User
from django.urls import reverse
from django.utils import timezone
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from investments.models import Security
from .models import FutureDateError, Transaction


class FutureDateTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)
        self.bank = Account.objects.create(user=self.user, name='BPI', account_type='savings',
                                           balance=D('10000.00'), opening_balance=D('10000.00'))
        self.gcash = Account.objects.create(user=self.user, name='GCash', account_type='ewallet')
        self.today = timezone.localdate()
        self.later = (self.today + timedelta(days=2)).isoformat()

    def post(self, on):
        return self.client.post(reverse('transaction-list'), {
            'account': str(self.bank.pk), 'transaction_type': 'expense', 'amount': '4000.00',
            'category': 'rent', 'transaction_date': on,
        }, format='json')

    def test_a_future_entry_is_refused(self):
        r = self.post(self.later)
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST, r.data)
        self.assertEqual(r.data['code'], 'future_date')
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.balance, D('10000.00'))

    def test_today_and_tomorrow_are_allowed(self):
        # Tomorrow on the server's (UTC) calendar can be today in Manila.
        for on in (self.today, self.today + timedelta(days=1)):
            self.assertEqual(self.post(on.isoformat()).status_code, status.HTTP_201_CREATED)

    def test_a_row_cannot_move_into_the_future(self):
        r = self.post(self.today.isoformat())
        url = reverse('transaction-detail', args=[r.data['id']])
        r = self.client.patch(url, {'transaction_date': self.later}, format='json')
        self.assertEqual(r.data['code'], 'future_date')

    def test_the_model_refuses_future_rows_too(self):
        row = Transaction(account=self.bank, transaction_type='expense', amount=D('10.00'),
                          transaction_date=self.today + timedelta(days=30))
        with self.assertRaises(FutureDateError):
            row.save()
        self.assertFalse(Transaction.objects.exists())

    def test_a_row_already_in_the_future_can_still_be_edited(self):
        # A row saved before the rule existed keeps working: only moving a
        # date into the future is refused.
        with mock.patch('transactions.models.latest_entry_date', return_value=date(2999, 1, 1)):
            r = self.post(self.later)
        url = reverse('transaction-detail', args=[r.data['id']])
        r = self.client.patch(url, {'amount': '3500.00', 'description': 'Rent'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)

    def test_transfers_trades_and_statements_follow_the_rule(self):
        r = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.bank.pk), 'to_account': str(self.gcash.pk), 'amount': '100.00', 'date': self.later,
        }, format='json')
        self.assertEqual(r.data['code'], 'future_date')

        broker = Account.objects.create(user=self.user, name='Broker', account_type='investment')
        vt = Security.objects.create(user=self.user, symbol='VT', currency='PHP')
        r = self.client.post(reverse('investment-transaction-list'), {
            'account': str(broker.pk), 'security': str(vt.pk), 'date': self.later,
            'kind': 'buy', 'quantity': '1', 'price': '100',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('future', r.data['detail'])

        r = self.client.post(reverse('reconciliation-list'), {
            'account': str(self.bank.pk), 'period_start': self.today.isoformat(), 'period_end': self.later,
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn('period_end', r.data)
