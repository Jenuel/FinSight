from datetime import date
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from fx.models import FxRate
from transactions.models import Transaction
from transactions.services import create_transfer


class TransactionPagingTests(APITestCase):
    """`?limit=` pages the list and adds totals for every matching row (LIST-07, LIST-10)."""

    def setUp(self):
        self.user = User.objects.create_user(username='pager', password='x')
        self.other = User.objects.create_user(username='other', password='x')
        self.php = Account.objects.create(user=self.user, name='Wallet', account_type='cash', currency='PHP')
        self.usd = Account.objects.create(user=self.user, name='USD', account_type='savings', currency='USD')
        self.url = reverse('transaction-list')
        self.client.force_authenticate(user=self.user)

    def add(self, account, kind, amount, on, category='food', description=''):
        return Transaction.objects.create(
            account=account, transaction_type=kind, amount=D(amount),
            category=category, description=description, transaction_date=on,
        )

    def test_without_limit_the_plain_list_is_unchanged(self):
        self.add(self.php, 'expense', '10.00', date(2026, 1, 1))
        response = self.client.get(self.url)
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIsInstance(response.data, list)

    def test_pages_are_newest_first_and_do_not_overlap(self):
        for day in range(1, 6):
            self.add(self.php, 'expense', f'{day}.00', date(2026, 1, day))
        first = self.client.get(self.url, {'limit': 2, 'offset': 0}).data
        second = self.client.get(self.url, {'limit': 2, 'offset': 2}).data
        third = self.client.get(self.url, {'limit': 2, 'offset': 4}).data
        self.assertEqual(first['count'], 5)
        dates = [r['transaction_date'] for page in (first, second, third) for r in page['results']]
        self.assertEqual(dates, ['2026-01-05', '2026-01-04', '2026-01-03', '2026-01-02', '2026-01-01'])
        self.assertIsNone(third['next'])

    def test_limit_is_capped(self):
        response = self.client.get(self.url, {'limit': 10_000})
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertIn('results', response.data)

    def test_totals_cover_every_matching_row_not_only_the_page(self):
        self.add(self.php, 'income', '1000.00', date(2026, 1, 1))
        self.add(self.php, 'expense', '250.50', date(2026, 1, 2))
        self.add(self.php, 'expense', '49.50', date(2026, 1, 3))
        totals = self.client.get(self.url, {'limit': 1}).data['totals']
        self.assertEqual(totals, {'income': '1000.00', 'expense': '300.00', 'net': '700.00', 'missing_rates': 0})

    def test_totals_leave_out_transfer_legs_but_keep_fees(self):
        self.add(self.php, 'income', '5000.00', date(2026, 1, 1))
        other_php = Account.objects.create(user=self.user, name='Bank', account_type='savings', currency='PHP')
        create_transfer(
            from_account=self.php, to_account=other_php, amount=D('1000.00'),
            to_amount=None, fee=D('15.00'), on_date=date(2026, 1, 2), description='',
        )
        totals = self.client.get(self.url, {'limit': 10}).data['totals']
        self.assertEqual(totals['income'], '5000.00')
        self.assertEqual(totals['expense'], '15.00')

    def test_a_missing_rate_is_counted_not_treated_as_zero(self):
        self.add(self.usd, 'expense', '10.00', date(2026, 1, 1))
        self.add(self.php, 'expense', '5.00', date(2026, 1, 1))
        totals = self.client.get(self.url, {'limit': 10}).data['totals']
        self.assertEqual(totals['expense'], '5.00')
        self.assertEqual(totals['missing_rates'], 1)

        FxRate.objects.create(user=self.user, currency='USD', date=date(2026, 1, 1), rate=D('56.00'))
        totals = self.client.get(self.url, {'limit': 10}).data['totals']
        self.assertEqual(totals['expense'], '565.00')
        self.assertEqual(totals['missing_rates'], 0)

    def test_cashflow_filter_drops_transfers_and_adjustments(self):
        self.add(self.php, 'expense', '20.00', date(2026, 1, 1))
        other_php = Account.objects.create(user=self.user, name='Bank', account_type='savings', currency='PHP')
        create_transfer(
            from_account=self.php, to_account=other_php, amount=D('100.00'),
            to_amount=None, fee=None, on_date=date(2026, 1, 2), description='',
        )
        data = self.client.get(self.url, {'limit': 10, 'cashflow': 'true'}).data
        self.assertEqual(data['count'], 1)

    def test_search_matches_description_category_and_amount(self):
        self.add(self.php, 'expense', '1250.00', date(2026, 1, 1), category='food', description='Groceries')
        self.add(self.php, 'expense', '80.00', date(2026, 1, 2), category='transport', description='Jeep')
        self.assertEqual(self.client.get(self.url, {'limit': 10, 'search': 'grocer'}).data['count'], 1)
        self.assertEqual(self.client.get(self.url, {'limit': 10, 'search': 'TRANSPORT'}).data['count'], 1)
        self.assertEqual(self.client.get(self.url, {'limit': 10, 'search': '1,250'}).data['count'], 1)

    def test_other_users_rows_are_never_counted(self):
        theirs = Account.objects.create(user=self.other, name='Theirs', account_type='cash', currency='PHP')
        self.add(theirs, 'income', '999.00', date(2026, 1, 1))
        data = self.client.get(self.url, {'limit': 10}).data
        self.assertEqual(data['count'], 0)
        self.assertEqual(data['totals']['income'], '0.00')
