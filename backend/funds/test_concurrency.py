"""
Two tabs spending from one fund at once must not both succeed.

Needs real row locks and separate connections, so it runs on PostgreSQL (as
CI does) and is skipped on the in-memory SQLite test settings.
"""
import threading
import unittest
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.db import connection, connections
from django.test import TransactionTestCase

from accounts.models import Account
from transactions.models import Transaction
from .errors import FundError
from .integrity import account_problems
from .services import FundPlan, create_fund


@unittest.skipUnless(connection.vendor == 'postgresql', 'needs PostgreSQL row locks')
class ConcurrentSpendTests(TransactionTestCase):
    def test_two_spends_that_together_exceed_a_fund(self):
        user = User.objects.create_user(username='u', password='p')
        account = Account.objects.create(
            user=user, name='BPI', account_type='savings',
            balance=D('5000.00'), opening_balance=D('5000.00'),
        )
        fund = create_fund(account, name='Spend Money', starting_amount='1000.00')

        barrier = threading.Barrier(2)
        results = []

        def spend():
            try:
                barrier.wait()
                txn = Transaction(account_id=account.pk, transaction_type='expense', amount=D('600.00'))
                txn.fund_plan = FundPlan(pocket=fund)
                txn.save()
                results.append('ok')
            except FundError as exc:
                results.append(exc.code)
            finally:
                connections.close_all()

        threads = [threading.Thread(target=spend) for _ in range(2)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()

        self.assertEqual(sorted(results), ['fund_insufficient', 'ok'])
        fund.refresh_from_db()
        account.refresh_from_db()
        self.assertEqual(fund.balance, D('400.00'))
        self.assertEqual(account.balance, D('4400.00'))
        self.assertEqual(account_problems(account, full=True), [])
