"""
Entries are dated when they happen (no future dates), and the other side of
a transfer survives its account's deletion as a row the person can remove.
"""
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


class OrphanedTransferTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)
        self.bank = Account.objects.create(user=self.user, name='BPI', account_type='savings',
                                           balance=D('10000.00'), opening_balance=D('10000.00'))
        self.gcash = Account.objects.create(user=self.user, name='GCash', account_type='ewallet')
        r = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.bank.pk), 'to_account': str(self.gcash.pk),
            'amount': '600.00', 'fee': '15.00', 'date': date(2026, 1, 10).isoformat(), 'description': 'Top up',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.group = r.data['transfer_group']

    def balance(self):
        self.bank.refresh_from_db()
        return self.bank.balance

    def test_deleting_one_side_leaves_the_other_as_a_deletable_transfer(self):
        self.assertEqual(self.client.delete(reverse('account-detail', args=[self.gcash.pk])).status_code, 204)
        # The money left BPI, so BPI keeps the rows and its balance.
        self.assertEqual(self.balance(), D('9385.00'))
        out = Transaction.objects.get(transfer_role='out')
        self.assertEqual(out.description, 'Top up (GCash, account deleted)')
        self.assertTrue(out.is_orphaned_transfer_leg)
        self.assertFalse(out.is_cashflow)
        # Editing a side is still refused; deleting it on its own is allowed.
        url = reverse('transaction-detail', args=[out.pk])
        self.assertEqual(self.client.patch(url, {'amount': '1.00'}, format='json').status_code, 400)
        self.assertEqual(self.client.delete(url).status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.balance(), D('9985.00'))

    def test_deleting_a_one_sided_transfer_is_not_refused_for_funds(self):
        # GCash -> BPI: BPI's side is income. Allocate all of BPI to a fund,
        # so taking the income back leaves Unassigned short.
        from funds.services import create_fund
        back = self.client.post(reverse('transfer-list'), {
            'from_account': str(self.gcash.pk), 'to_account': str(self.bank.pk), 'amount': '200.00', 'date': '2026-01-11',
        }, format='json')
        self.assertEqual(back.status_code, status.HTTP_201_CREATED, back.data)
        create_fund(account=self.bank, name='Rent', color='green', starting_amount=self.balance())
        self.client.delete(reverse('account-detail', args=[self.gcash.pk]))
        leg = Transaction.objects.get(transfer_role='in', account=self.bank)
        r = self.client.delete(reverse('transaction-detail', args=[leg.pk]))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT, getattr(r, 'data', None))
        self.assertEqual(self.balance(), D('9385.00'))

    def test_a_live_transfer_side_still_cannot_be_deleted_alone(self):
        out = Transaction.objects.get(transfer_role='out')
        self.assertFalse(out.is_orphaned_transfer_leg)
        self.assertEqual(self.client.delete(reverse('transaction-detail', args=[out.pk])).status_code, 400)

    def test_the_transfer_endpoint_removes_what_is_left(self):
        self.client.delete(reverse('account-detail', args=[self.gcash.pk]))
        r = self.client.delete(reverse('transfer-detail', args=[self.group]))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        self.assertEqual(self.balance(), D('10000.00'))
