"""
Regression tests for request-level hardening: throttling, DRF's handling of
hostile request bodies, and responses that must not reveal whether another
user's record exists.
"""
import bz2
import uuid
from unittest.mock import patch

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account
from config.throttles import ReportsRateThrottle
from investments.views import holdings
from networth.views import net_worth
from transactions.models import Transaction


class ThrottlingTests(APITestCase):
    def test_health_check_is_never_throttled(self):
        # More than the anonymous rate (60/min): a 429 here would read as
        # "unhealthy" to the platform and restart the instance.
        for _ in range(70):
            self.assertEqual(self.client.get('/api/health/').status_code, status.HTTP_200_OK)

    def test_reports_have_their_own_tighter_limit(self):
        for view in (net_worth, holdings):
            self.assertIn(ReportsRateThrottle, view.cls.throttle_classes)


class HostileBodyTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.account = Account.objects.create(user=self.user, name='Cash', account_type='cash')
        self.client.force_authenticate(user=self.user)

    def test_compression_codec_as_charset_is_refused(self):
        # DRF before 3.18.2 decoded the body with any codec named in the
        # charset, so a few compressed bytes inflated to ~100 MiB in a worker.
        body = bz2.compress(
            b'{"account": "%s", "transaction_type": "expense", "amount": "1.00", '
            b'"transaction_date": "2026-01-01"}' % str(self.account.pk).encode()
        )
        response = self.client.generic(
            'POST', reverse('transaction-list'), body,
            content_type='application/json; charset=bz2_codec',
        )
        self.assertIn(response.status_code, (status.HTTP_400_BAD_REQUEST, status.HTTP_415_UNSUPPORTED_MEDIA_TYPE))
        self.assertFalse(Transaction.objects.exists())


class ForeignIdTests(APITestCase):
    """
    Another user's account id must fail exactly like an id that doesn't exist.
    A different message for a foreign id confirms to the caller that the
    account is real.
    """

    def setUp(self):
        self.user = User.objects.create_user(username='me', password='p')
        self.mine = Account.objects.create(user=self.user, name='Cash', account_type='cash')
        other = User.objects.create_user(username='them', password='p')
        self.foreign_cash = Account.objects.create(user=other, name='Their cash', account_type='cash')
        self.foreign_house = Account.objects.create(user=other, name='Their house', account_type='property')
        self.client.force_authenticate(user=self.user)

    def _error(self, url, field, body, account_id):
        response = self.client.post(url, {**body, field: str(account_id)}, format='json')
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST, response.content)
        # The message names the id it was given; compare it without the id.
        return [str(m).replace(str(account_id), '<id>') for m in response.json()[field]]

    def assert_same_error(self, url, field, body, foreign):
        self.assertEqual(
            self._error(url, field, body, foreign),
            self._error(url, field, body, uuid.uuid4()),
        )

    def test_transaction_account(self):
        body = {'transaction_type': 'expense', 'amount': '1.00', 'transaction_date': '2026-01-01'}
        self.assert_same_error(reverse('transaction-list'), 'account', body, self.foreign_cash.pk)

    def test_transfer_accounts(self):
        url = reverse('transfer-list')
        body = {'amount': '1.00', 'date': '2026-01-01'}
        self.assert_same_error(url, 'to_account', {**body, 'from_account': str(self.mine.pk)}, self.foreign_cash.pk)
        self.assert_same_error(url, 'from_account', {**body, 'to_account': str(self.mine.pk)}, self.foreign_cash.pk)

    def test_reconciliation_account(self):
        body = {'period_start': '2026-01-01', 'opening_balance': '0.00'}
        self.assert_same_error(reverse('reconciliation-list'), 'account', body, self.foreign_cash.pk)

    def test_valuation_account(self):
        body = {'date': '2026-01-01', 'value': '100.00'}
        self.assert_same_error(reverse('valuation-list'), 'account', body, self.foreign_house.pk)


class ListCapTests(APITestCase):
    """Unpaged lists are capped; paged lists stay complete and in a stable order."""

    def setUp(self):
        self.user = User.objects.create_user(username='lister', password='p')
        self.client.force_authenticate(user=self.user)

    def test_unpaged_list_over_the_cap_is_refused(self):
        for i in range(4):
            Account.objects.create(user=self.user, name=f'A{i}', account_type='cash')
        with patch('config.pagination.MAX_UNPAGED_ROWS', 3):
            response = self.client.get(reverse('account-list'))
        self.assertEqual(response.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertEqual(response.json()['code'], 'page_required')

    def test_unpaged_list_at_the_cap_is_the_plain_array(self):
        for i in range(3):
            Account.objects.create(user=self.user, name=f'A{i}', account_type='cash')
        with patch('config.pagination.MAX_UNPAGED_ROWS', 3):
            response = self.client.get(reverse('account-list'))
        self.assertEqual(response.status_code, status.HTTP_200_OK)
        self.assertEqual(len(response.json()), 3)

    def test_pages_over_tied_ordering_cover_every_row_once(self):
        # Accounts order by name alone; every one here has the same name.
        ids = {str(Account.objects.create(user=self.user, name='Same', account_type='cash').pk) for _ in range(7)}
        seen = []
        for offset in range(0, 8, 2):
            page = self.client.get(reverse('account-list'), {'limit': 2, 'offset': offset}).json()
            seen += [row['id'] for row in page['results']]
        self.assertEqual(sorted(seen), sorted(ids))

    def test_transaction_pages_can_skip_totals(self):
        account = Account.objects.create(user=self.user, name='Cash', account_type='cash')
        Transaction.objects.create(account=account, transaction_type='expense', amount='1.00')
        url = reverse('transaction-list')
        self.assertIn('totals', self.client.get(url, {'limit': 10}).json())
        self.assertNotIn('totals', self.client.get(url, {'limit': 10, 'totals': 'false'}).json())
