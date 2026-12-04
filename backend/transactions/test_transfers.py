from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from fx.models import FxRate
from .models import Transaction, LedgerBypassError


class TransferTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.other = User.objects.create_user(username='o', password='p')
        self.bank = Account.objects.create(user=self.user, name='BPI', account_type='savings', currency='PHP',
                                           balance=D('10000.00'), opening_balance=D('10000.00'))
        self.gcash = Account.objects.create(user=self.user, name='GCash', account_type='ewallet', currency='PHP')
        self.card = Account.objects.create(user=self.user, name='Card', account_type='credit', currency='PHP',
                                           balance=D('-3000.00'), opening_balance=D('-3000.00'))
        self.usd = Account.objects.create(user=self.user, name='USD Wallet', account_type='ewallet', currency='USD')
        self.foreign = Account.objects.create(user=self.other, name='Theirs', account_type='cash', currency='PHP')
        self.url = reverse('transfer-list')
        self.client.force_authenticate(user=self.user)

    def balances(self):
        for acc in (self.bank, self.gcash, self.card, self.usd):
            acc.refresh_from_db()
        return self.bank.balance, self.gcash.balance, self.card.balance, self.usd.balance

    def post(self, **data):
        data.setdefault('date', '2026-11-30')
        return self.client.post(self.url, data, format='json')

    def test_transfer_moves_money_and_links_rows(self):
        r = self.post(from_account=self.bank.id, to_account=self.gcash.id, amount='1500.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        bank, gcash, _, _ = self.balances()
        self.assertEqual(bank, D('8500.00'))
        self.assertEqual(gcash, D('1500.00'))
        rows = Transaction.objects.filter(transfer_group=r.data['transfer_group'])
        self.assertEqual(sorted(rows.values_list('transfer_role', flat=True)), ['in', 'out'])
        self.assertTrue(all(not t.is_cashflow for t in rows))

    def test_fee_is_a_third_row_that_counts_as_spending(self):
        r = self.post(from_account=self.bank.id, to_account=self.gcash.id, amount='1000.00', fee='15.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        bank, gcash, _, _ = self.balances()
        self.assertEqual(bank, D('8985.00'))
        self.assertEqual(gcash, D('1000.00'))
        fee = Transaction.objects.get(transfer_role='fee')
        self.assertEqual(fee.category, 'Fees')
        self.assertTrue(fee.is_cashflow)

    def test_credit_card_payment_reduces_amount_owed(self):
        r = self.post(from_account=self.bank.id, to_account=self.card.id, amount='3000.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        bank, _, card, _ = self.balances()
        self.assertEqual(bank, D('7000.00'))
        self.assertEqual(card, D('0.00'))

    def test_cross_currency_needs_amount_received_and_stores_both(self):
        r = self.post(from_account=self.bank.id, to_account=self.usd.id, amount='5600.00')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        r = self.post(from_account=self.bank.id, to_account=self.usd.id, amount='5600.00', to_amount='100.00')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        bank, _, _, usd = self.balances()
        self.assertEqual(bank, D('4400.00'))
        self.assertEqual(usd, D('100.00'))

    def test_same_currency_amounts_must_match(self):
        r = self.post(from_account=self.bank.id, to_account=self.gcash.id, amount='100.00', to_amount='90.00')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(Transaction.objects.exists())

    def test_cannot_transfer_to_another_users_account(self):
        r = self.post(from_account=self.bank.id, to_account=self.foreign.id, amount='100.00')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertFalse(Transaction.objects.exists())

    def test_delete_transfer_reverses_every_row(self):
        r = self.post(from_account=self.bank.id, to_account=self.gcash.id, amount='1000.00', fee='15.00')
        r = self.client.delete(reverse('transfer-detail', kwargs={'pk': r.data['transfer_group']}))
        self.assertEqual(r.status_code, status.HTTP_204_NO_CONTENT)
        bank, gcash, _, _ = self.balances()
        self.assertEqual(bank, D('10000.00'))
        self.assertEqual(gcash, D('0.00'))
        self.assertFalse(Transaction.objects.exists())

    def test_other_user_cannot_delete_my_transfer(self):
        r = self.post(from_account=self.bank.id, to_account=self.gcash.id, amount='100.00')
        self.client.force_authenticate(user=self.other)
        r = self.client.delete(reverse('transfer-detail', kwargs={'pk': r.data['transfer_group']}))
        self.assertEqual(r.status_code, status.HTTP_404_NOT_FOUND)
        self.assertEqual(Transaction.objects.count(), 2)

    def test_one_leg_cannot_be_edited_or_deleted_alone(self):
        self.post(from_account=self.bank.id, to_account=self.gcash.id, amount='100.00')
        leg = Transaction.objects.get(transfer_role='out')
        url = reverse('transaction-detail', kwargs={'pk': leg.id})
        self.assertEqual(self.client.patch(url, {'amount': '50.00'}, format='json').status_code, 400)
        r = self.client.delete(url)
        self.assertEqual(r.status_code, 400)
        # The same {"detail": "..."} body as every other business error, not a bare list.
        self.assertIsInstance(r.data['detail'], str)
        self.assertEqual(Transaction.objects.count(), 2)
        self.bank.refresh_from_db()
        self.assertEqual(self.bank.balance, D('9900.00'))

    def test_client_cannot_forge_transfer_fields(self):
        r = self.client.post(reverse('transaction-list'), {
            'account': self.bank.id, 'transaction_type': 'expense', 'amount': '10.00', 'category': 'Food',
            'transfer_role': 'out', 'transfer_group': '00000000-0000-0000-0000-000000000001',
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        tx = Transaction.objects.get(pk=r.data['id'])
        self.assertIsNone(tx.transfer_role)
        self.assertIsNone(tx.transfer_group)

    def test_client_cannot_forge_reconciliation_results(self):
        from reconciliation.models import ReconciliationSession
        theirs = ReconciliationSession.objects.create(account=self.foreign, period_start='2026-11-01',
                                                      opening_balance=D('0'))
        forged = {
            'reconciliation_session': str(theirs.id), 'is_adjustment': True,
            'reconciliation_status': 'cleared',
        }
        r = self.client.post(reverse('transaction-list'), {
            'account': self.bank.id, 'transaction_type': 'expense', 'amount': '10.00', 'category': 'Food',
            'entry_type': 'estimated', 'is_backdated': True, **forged,
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED)
        tx = Transaction.objects.get(pk=r.data['id'])
        self.assertEqual((tx.reconciliation_session, tx.is_adjustment, tx.reconciliation_status), (None, False, 'pending'))
        # The user's own description of the entry is still theirs to set.
        self.assertEqual((tx.entry_type, tx.is_backdated), ('estimated', True))

        r = self.client.patch(reverse('transaction-detail', kwargs={'pk': tx.id}), forged, format='json')
        self.assertEqual(r.status_code, status.HTTP_200_OK)
        tx.refresh_from_db()
        self.assertEqual((tx.reconciliation_session, tx.is_adjustment, tx.reconciliation_status), (None, False, 'pending'))


class LedgerGuardTests(APITestCase):
    """The ORM paths that would skip Transaction.save()/delete() are blocked."""

    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.account = Account.objects.create(user=self.user, name='Cash', account_type='cash')
        self.tx = Transaction.objects.create(account=self.account, transaction_type='expense',
                                             amount=D('10.00'), category='Food')

    def test_bulk_update_of_balance_fields_is_blocked(self):
        with self.assertRaises(LedgerBypassError):
            Transaction.objects.filter(pk=self.tx.pk).update(amount=1)
        with self.assertRaises(LedgerBypassError):
            Transaction.objects.filter(pk=self.tx.pk).update(account=self.account)

    def test_bulk_update_of_other_fields_is_allowed(self):
        Transaction.objects.filter(pk=self.tx.pk).update(reconciliation_status='cleared')
        self.tx.refresh_from_db()
        self.assertEqual(self.tx.reconciliation_status, 'cleared')

    def test_bulk_delete_and_bulk_create_are_blocked(self):
        with self.assertRaises(LedgerBypassError):
            Transaction.objects.all().delete()
        with self.assertRaises(LedgerBypassError):
            Transaction.objects.bulk_create([Transaction(account=self.account, transaction_type='income', amount=1)])

    def test_deleting_the_account_still_cascades(self):
        self.account.delete()
        self.assertFalse(Transaction.objects.exists())

    def test_transactions_cannot_go_on_a_manually_valued_account(self):
        house = Account.objects.create(user=self.user, name='House', account_type='property')
        self.client.force_authenticate(user=self.user)
        r = self.client.post(reverse('transaction-list'), {
            'account': house.id, 'transaction_type': 'income', 'amount': '10.00', 'category': 'X'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)

    def test_amount_base_is_null_without_a_rate_and_set_with_one(self):
        usd = Account.objects.create(user=self.user, name='USD', account_type='cash', currency='USD')
        Transaction.objects.create(account=usd, transaction_type='income', amount=10, category='Gift',
                                   transaction_date='2026-11-15')
        self.client.force_authenticate(user=self.user)
        r = self.client.get(reverse('transaction-list'), {'account': usd.id})
        self.assertIsNone(r.data[0]['amount_base'])
        FxRate.objects.create(user=self.user, currency='USD', date='2026-11-01', rate='56.00')
        r = self.client.get(reverse('transaction-list'), {'account': usd.id})
        self.assertEqual(r.data[0]['amount_base'], '560.00')
        r = self.client.get(reverse('transaction-list'), {'account': self.account.id})
        self.assertEqual(r.data[0]['amount_base'], '10.00')
