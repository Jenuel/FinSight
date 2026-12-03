from datetime import date
from decimal import Decimal as D
from io import StringIO

from django.contrib.auth.models import User
from django.core.management import call_command
from django.core.management.base import CommandError
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from fx.models import FxRate
from transactions.models import Transaction
from .models import Account, ValuationEntry


class OpeningBalanceTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)

    def create(self, **data):
        return self.client.post(reverse('account-list'), data, format='json')

    def test_initial_balance_is_stored_as_opening_balance(self):
        r = self.create(name='BPI', account_type='savings', initial_balance='2500.00', opened_on='2026-01-15')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        acc = Account.objects.get(pk=r.data['id'])
        self.assertEqual(acc.opening_balance, D('2500.00'))
        self.assertEqual(acc.balance, D('2500.00'))
        self.assertEqual(acc.opened_on, date(2026, 1, 15))
        self.assertEqual(acc.currency, 'PHP')
        self.assertEqual(r.data['classification'], 'asset')
        self.assertEqual(r.data['valuation_mode'], 'ledger')
        self.assertEqual(r.data['current_value_base'], '2500.00')

    def test_credit_card_is_a_liability(self):
        r = self.create(name='Card', account_type='credit', initial_balance='-1200.00')
        self.assertEqual(r.data['classification'], 'liability')
        self.assertEqual(r.data['current_value'], '-1200.00')

    def test_manual_account_initial_value_becomes_first_valuation(self):
        r = self.create(name='Condo', account_type='property', initial_balance='4500000.00', opened_on='2024-06-01')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        acc = Account.objects.get(pk=r.data['id'])
        self.assertEqual(acc.balance, D('0.00'))
        entry = ValuationEntry.objects.get(account=acc)
        self.assertEqual((entry.date, entry.value), (date(2024, 6, 1), D('4500000.00')))
        self.assertEqual(r.data['valuation_mode'], 'manual')
        self.assertEqual(r.data['current_value'], '4500000.00')

    def test_investment_account_cannot_start_with_a_balance(self):
        r = self.create(name='Broker', account_type='investment', initial_balance='100.00')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_currency_must_be_iso_code_and_is_uppercased(self):
        self.assertEqual(self.create(name='X', currency='pesos').status_code, status.HTTP_400_BAD_REQUEST)
        r = self.create(name='Y', currency='usd')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data['currency'], 'USD')

    def test_currency_is_locked_once_the_account_has_transactions(self):
        r = self.create(name='Wallet', account_type='cash')
        url = reverse('account-detail', kwargs={'pk': r.data['id']})
        self.assertEqual(self.client.patch(url, {'currency': 'USD'}, format='json').status_code, 200)
        Transaction.objects.create(account_id=r.data['id'], transaction_type='income', amount=5, category='X')
        self.assertEqual(self.client.patch(url, {'currency': 'EUR'}, format='json').status_code, 400)
        self.assertEqual(self.client.patch(url, {'name': 'Renamed'}, format='json').status_code, 200)

    def test_valuation_mode_cannot_change_once_there_is_activity(self):
        r = self.create(name='Wallet', account_type='cash')
        Transaction.objects.create(account_id=r.data['id'], transaction_type='income', amount=5, category='X')
        url = reverse('account-detail', kwargs={'pk': r.data['id']})
        self.assertEqual(self.client.patch(url, {'account_type': 'property'}, format='json').status_code, 400)
        self.assertEqual(self.client.patch(url, {'account_type': 'savings'}, format='json').status_code, 200)

    def test_current_value_base_converts_foreign_accounts(self):
        r = self.create(name='USD', account_type='savings', currency='USD', initial_balance='100.00')
        self.assertIsNone(r.data['current_value_base'])
        FxRate.objects.create(user=self.user, currency='USD', date='2020-01-01', rate='57.25')
        r = self.client.get(reverse('account-detail', kwargs={'pk': r.data['id']}))
        self.assertEqual(r.data['current_value_base'], '5725.00')


class ValuationEntryTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.other = User.objects.create_user(username='o', password='p')
        self.house = Account.objects.create(user=self.user, name='House', account_type='property')
        self.cash = Account.objects.create(user=self.user, name='Cash', account_type='cash')
        self.theirs = Account.objects.create(user=self.other, name='Their House', account_type='property')
        self.client.force_authenticate(user=self.user)
        self.url = reverse('valuation-list')

    def test_add_valuation_to_manual_account(self):
        r = self.client.post(self.url, {'account': self.house.id, 'date': '2026-06-30', 'value': '5000000'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        r = self.client.post(self.url, {'account': self.house.id, 'date': '2026-06-30', 'value': '1'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_rejects_ledger_accounts_and_other_users(self):
        for acc in (self.cash, self.theirs):
            r = self.client.post(self.url, {'account': acc.id, 'date': '2026-06-30', 'value': '1'}, format='json')
            self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_list_is_scoped_to_owner(self):
        ValuationEntry.objects.create(account=self.theirs, date='2026-01-01', value=1)
        ValuationEntry.objects.create(account=self.house, date='2026-01-01', value=2)
        r = self.client.get(self.url)
        self.assertEqual([v['value'] for v in r.data], ['2.00'])


class VerifyBalancesTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.acc = Account.objects.create(user=self.user, name='Cash', account_type='cash',
                                          balance=D('100.00'), opening_balance=D('100.00'))
        Transaction.objects.create(account=self.acc, transaction_type='income', amount=D('50.00'), category='X')
        Transaction.objects.create(account=self.acc, transaction_type='expense', amount=D('20.00'), category='Y')

    def run_cmd(self, *args):
        out = StringIO()
        call_command('verify_balances', *args, stdout=out)
        return out.getvalue()

    def test_clean_ledger_passes(self):
        self.acc.refresh_from_db()
        self.assertEqual(self.acc.balance, D('130.00'))
        self.assertIn('match', self.run_cmd())

    def test_drift_is_reported_and_only_fixed_with_flag(self):
        Account.objects.filter(pk=self.acc.pk).update(balance=D('999.00'))
        with self.assertRaises(CommandError):
            self.run_cmd()
        self.acc.refresh_from_db()
        self.assertEqual(self.acc.balance, D('999.00'))

        out = self.run_cmd('--fix')
        self.assertIn('Repaired 1', out)
        self.acc.refresh_from_db()
        self.assertEqual(self.acc.balance, D('130.00'))
        self.assertIn('match', self.run_cmd())
