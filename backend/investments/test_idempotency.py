"""A repeated create with the same request_id records once (STATE-06)."""
import uuid
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from transactions.models import Transaction
from .models import InvestmentTransaction, Security


class RepeatedCreateTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)
        self.cash = Account.objects.create(user=self.user, name='Cash', account_type='savings',
                                           balance=D('5000.00'), opening_balance=D('5000.00'))
        self.broker = Account.objects.create(user=self.user, name='Broker', account_type='investment')
        self.vt = Security.objects.create(user=self.user, symbol='VT', currency='PHP')

    def test_a_retried_trade_records_once(self):
        body = {
            'account': str(self.broker.pk), 'security': str(self.vt.pk), 'date': '2026-02-01',
            'kind': 'buy', 'quantity': '1', 'price': '1000', 'cash_account': str(self.cash.pk),
            'request_id': str(uuid.uuid4()),
        }
        first = self.client.post(reverse('investment-transaction-list'), body, format='json')
        again = self.client.post(reverse('investment-transaction-list'), body, format='json')
        self.assertEqual((first.status_code, again.status_code), (201, 201))
        self.assertEqual(again['Idempotent-Replayed'], 'true')
        self.assertEqual(again.data['id'], first.data['id'])
        self.assertEqual(InvestmentTransaction.objects.count(), 1)
        self.assertEqual(Transaction.objects.count(), 1)
        self.cash.refresh_from_db()
        self.assertEqual(self.cash.balance, D('4000.00'))

    def test_a_retried_account_create_makes_one_account(self):
        body = {'name': 'GCash', 'account_type': 'ewallet', 'initial_balance': '50.00', 'request_id': str(uuid.uuid4())}
        first = self.client.post(reverse('account-list'), body, format='json')
        again = self.client.post(reverse('account-list'), body, format='json')
        self.assertEqual((first.status_code, again.status_code), (201, 201))
        self.assertEqual(again.data['id'], first.data['id'])
        self.assertEqual(Account.objects.filter(name='GCash').count(), 1)

    def test_without_a_request_id_each_post_records(self):
        body = {'name': 'Wallet', 'account_type': 'cash'}
        self.client.post(reverse('account-list'), body, format='json')
        self.client.post(reverse('account-list'), body, format='json')
        self.assertEqual(Account.objects.filter(name='Wallet').count(), 2)
