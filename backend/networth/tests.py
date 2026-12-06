from datetime import date, timedelta
from decimal import Decimal as D
from unittest.mock import patch

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from accounts.models import Account, ValuationEntry
from fx.models import FxRate
from transactions.models import Transaction
from .services import MAX_POINTS, iter_period_ends, period_ends


class PeriodEndTests(APITestCase):
    def test_month_ends_then_the_end_date(self):
        self.assertEqual(
            period_ends(date(2026, 1, 15), date(2026, 3, 10), 'month'),
            [date(2026, 1, 31), date(2026, 2, 28), date(2026, 3, 10)],
        )
        self.assertEqual(period_ends(date(2026, 3, 1), date(2026, 3, 31), 'month'), [date(2026, 3, 31)])


class NetWorthTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.other = User.objects.create_user(username='o', password='p')
        mk = lambda **kw: Account.objects.create(user=self.user, **kw)
        self.bank = mk(name='Bank', account_type='savings', balance=D('10000'), opening_balance=D('10000'),
                       opened_on=date(2026, 1, 1))
        self.card = mk(name='Card', account_type='credit', opened_on=date(2026, 1, 1))
        self.house = mk(name='House', account_type='property', opened_on=date(2026, 1, 1))
        self.usd = mk(name='USD', account_type='savings', currency='USD', balance=D('100'),
                      opening_balance=D('100'), opened_on=date(2026, 2, 1))
        Account.objects.create(user=self.other, name='Not mine', account_type='cash', balance=D('1e6'),
                               opening_balance=D('1e6'), opened_on=date(2026, 1, 1))

        Transaction.objects.create(account=self.bank, transaction_type='expense', amount=D('2000'),
                                   category='Rent', transaction_date=date(2026, 2, 10))
        Transaction.objects.create(account=self.card, transaction_type='expense', amount=D('500'),
                                   category='Food', transaction_date=date(2026, 1, 20))
        ValuationEntry.objects.create(account=self.house, date=date(2026, 1, 1), value=D('1000000'))
        ValuationEntry.objects.create(account=self.house, date=date(2026, 3, 1), value=D('1100000'))
        self.client.force_authenticate(user=self.user)

    def get(self, **params):
        return self.client.get(reverse('net-worth'), params)

    def test_series_values_each_mode_and_flags_missing_rates(self):
        r = self.get(**{'from': '2026-01-01', 'to': '2026-03-31'})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        jan, feb, mar = r.data['points']
        self.assertEqual(jan, {'date': '2026-01-31', 'assets': '1010000.00', 'liabilities': '500.00',
                               'net_worth': '1009500.00', 'complete': True})
        # USD account opens in Feb with no rate: point is flagged, not guessed.
        self.assertFalse(feb['complete'])
        self.assertEqual(feb['assets'], '1008000.00')
        self.assertEqual(r.data['missing_rates'], [{'currency': 'USD', 'needed_on': '2026-02-28'}])

        FxRate.objects.create(user=self.user, currency='USD', date=date(2026, 1, 1), rate=D('56.00'))
        r = self.get(**{'from': '2026-01-01', 'to': '2026-03-31'})
        jan, feb, mar = r.data['points']
        self.assertTrue(feb['complete'])
        self.assertEqual(feb['assets'], '1013600.00')  # 8000 + 1,000,000 + 5600
        self.assertEqual(mar['net_worth'], '1113100.00')  # 8000 + 1,100,000 + 5600 - 500
        self.assertEqual(r.data['missing_rates'], [])
        by_name = {a['name']: a for a in r.data['accounts']}
        self.assertEqual(by_name['Card']['classification'], 'liability')
        self.assertEqual(by_name['USD']['value_base'], '5600.00')
        self.assertNotIn('Not mine', by_name)

    def test_rejects_bad_params(self):
        self.assertEqual(self.get(interval='year').status_code, 400)
        self.assertEqual(self.get(**{'from': 'nope'}).status_code, 400)
        self.assertEqual(self.get(**{'from': '2026-05-01', 'to': '2026-01-01'}).status_code, 400)

    def test_requires_auth(self):
        self.client.force_authenticate(user=None)
        self.assertEqual(self.get().status_code, status.HTTP_401_UNAUTHORIZED)

    def test_huge_range_is_refused_without_building_it(self):
        # Years 1 to 9999 daily is 3.6 million dates; only MAX_POINTS + 1 may
        # ever be generated before the request is refused.
        generated = []

        def counting(*args):
            for day in iter_period_ends(*args):
                generated.append(day)
                yield day

        with patch('networth.services.iter_period_ends', counting):
            r = self.get(**{'from': '0001-01-01', 'to': '9999-12-30', 'interval': 'day'})
        self.assertEqual(r.status_code, status.HTTP_400_BAD_REQUEST)
        self.assertIn(f'more than {MAX_POINTS} points', r.data['detail'])
        self.assertEqual(len(generated), MAX_POINTS + 1)

    def test_exactly_max_points_is_allowed(self):
        start = date(2026, 1, 1)
        end = start + timedelta(days=MAX_POINTS - 1)
        r = self.get(**{'from': start.isoformat(), 'to': end.isoformat(), 'interval': 'day'})
        self.assertEqual(r.status_code, status.HTTP_200_OK, r.data)
        self.assertEqual(len(r.data['points']), MAX_POINTS)


class PeriodEndLimitTests(APITestCase):
    def test_last_representable_dates_do_not_overflow(self):
        # Stepping past date.max raised OverflowError, an unhandled 500.
        self.assertEqual(
            period_ends(date(9999, 12, 30), date(9999, 12, 31), 'day'),
            [date(9999, 12, 30), date(9999, 12, 31)],
        )
        weeks = period_ends(date(9999, 12, 1), date(9999, 12, 31), 'week')
        self.assertEqual(weeks[-1], date(9999, 12, 31))
        self.assertEqual(period_ends(date(9999, 11, 1), date(9999, 12, 31), 'month'),
                         [date(9999, 11, 30), date(9999, 12, 31)])
