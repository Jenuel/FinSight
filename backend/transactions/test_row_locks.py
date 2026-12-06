"""
Transaction.save()/delete() work from the stored row, read under lock, not
from the caller's in-memory copy. A stale copy (another tab, a retried
request) must never move a balance twice or by the wrong amount.

The model-level tests run anywhere. The thread tests need real row locks and
separate connections, so they run on PostgreSQL (as CI does) and are skipped
on the in-memory SQLite test settings.
"""
import threading
import unittest
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.db import connection, connections
from django.test import TestCase, TransactionTestCase
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APIClient, APITestCase

from accounts.models import Account
from funds.integrity import account_problems
from investments.models import InvestmentTransaction, Security
from .models import Transaction


def rebuilt_balance(account):
    """opening_balance + Σ signed rows, as the stored balance must always be."""
    return account.opening_balance + sum(
        (t.signed_amount for t in Transaction.objects.filter(account=account)), D('0')
    )


class StaleCopyTests(TestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.account = Account.objects.create(
            user=self.user, name='BPI', account_type='savings',
            balance=D('10000.00'), opening_balance=D('10000.00'),
        )
        self.row = Transaction.objects.create(
            account=self.account, transaction_type='expense', amount=D('500.00'),
        )

    def balance(self):
        self.account.refresh_from_db()
        return self.account.balance

    def test_deleting_the_same_row_twice_reverses_it_once(self):
        first = Transaction.objects.get(pk=self.row.pk)
        second = Transaction.objects.get(pk=self.row.pk)
        self.assertEqual(first.delete()[0], 1)
        self.assertEqual(second.delete(), (0, {}))
        self.assertEqual(self.balance(), D('10000.00'))
        self.assertEqual(self.balance(), rebuilt_balance(self.account))

    def test_a_stale_delete_reverses_the_stored_amount(self):
        stale = Transaction.objects.get(pk=self.row.pk)
        self.row.amount = D('200.00')
        self.row.save()
        self.assertEqual(self.balance(), D('9800.00'))
        # The stale copy still says 500; the row says 200.
        stale.delete()
        self.assertEqual(self.balance(), D('10000.00'))

    def test_a_stale_delete_reverses_from_the_account_the_row_is_on_now(self):
        other = Account.objects.create(
            user=self.user, name='GCash', account_type='ewallet',
            balance=D('1000.00'), opening_balance=D('1000.00'),
        )
        stale = Transaction.objects.get(pk=self.row.pk)
        self.row.account = other
        self.row.save()
        stale.delete()
        other.refresh_from_db()
        self.assertEqual((self.balance(), other.balance), (D('10000.00'), D('1000.00')))

    def test_editing_a_deleted_row_is_refused(self):
        stale = Transaction.objects.get(pk=self.row.pk)
        self.row.delete()
        stale.amount = D('900.00')
        with self.assertRaises(Transaction.DoesNotExist):
            stale.save()
        self.assertEqual(self.balance(), D('10000.00'))
        self.assertFalse(Transaction.objects.filter(pk=self.row.pk).exists())


class AlreadyDeletedApiTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.client.force_authenticate(user=self.user)
        self.cash = Account.objects.create(
            user=self.user, name='Cash', account_type='savings',
            balance=D('5000.00'), opening_balance=D('5000.00'),
        )

    def test_deleting_a_trade_twice_restores_its_cash_once(self):
        broker = Account.objects.create(user=self.user, name='Broker', account_type='investment')
        vt = Security.objects.create(user=self.user, symbol='VT', currency='PHP')
        r = self.client.post(reverse('investment-transaction-list'), {
            'account': broker.id, 'security': vt.id, 'date': '2026-02-01',
            'kind': 'buy', 'quantity': '1', 'price': '1000', 'cash_account': self.cash.id,
        }, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        first = InvestmentTransaction.objects.get(pk=r.data['id'])
        second = InvestmentTransaction.objects.get(pk=r.data['id'])
        first.delete()
        self.assertEqual(second.delete(), (0, {}))
        self.cash.refresh_from_db()
        self.assertEqual(self.cash.balance, D('5000.00'))
        self.assertFalse(Transaction.objects.exists())


@unittest.skipUnless(connection.vendor == 'postgresql', 'needs PostgreSQL row locks')
class ConcurrentWriteTests(TransactionTestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.account = Account.objects.create(
            user=self.user, name='BPI', account_type='savings',
            balance=D('10000.00'), opening_balance=D('10000.00'),
        )
        self.row = Transaction.objects.create(
            account=self.account, transaction_type='expense', amount=D('100.00'),
        )

    def race(self, *calls):
        barrier = threading.Barrier(len(calls))
        results = [None] * len(calls)

        def run(i, call):
            try:
                client = APIClient()
                client.force_authenticate(user=self.user)
                barrier.wait()
                results[i] = call(client).status_code
            finally:
                connections.close_all()

        threads = [threading.Thread(target=run, args=(i, c)) for i, c in enumerate(calls)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        return results

    def url(self):
        return reverse('transaction-detail', kwargs={'pk': self.row.pk})

    def assert_ledger_holds(self):
        self.account.refresh_from_db()
        self.assertEqual(self.account.balance, rebuilt_balance(self.account))
        self.assertEqual(account_problems(self.account, full=True), [])

    def test_two_deletes_of_one_row(self):
        results = self.race(lambda c: c.delete(self.url()), lambda c: c.delete(self.url()))
        self.assertEqual(sorted(results), [status.HTTP_204_NO_CONTENT, status.HTTP_404_NOT_FOUND])
        self.assert_ledger_holds()
        self.assertEqual(self.account.balance, D('10000.00'))

    def test_two_edits_of_one_row(self):
        results = self.race(
            lambda c: c.patch(self.url(), {'amount': '200.00'}, format='json'),
            lambda c: c.patch(self.url(), {'amount': '300.00'}, format='json'),
        )
        self.assertEqual(results, [status.HTTP_200_OK, status.HTTP_200_OK])
        self.assert_ledger_holds()
        self.row.refresh_from_db()
        self.assertEqual(self.account.balance, D('10000.00') - self.row.amount)
