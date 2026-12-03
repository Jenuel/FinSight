from datetime import date
from decimal import Decimal as D

from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework import status
from rest_framework.test import APITestCase

from .models import FxRate
from .services import RateBook, MissingRateError, convert


class ConvertTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.other = User.objects.create_user(username='o', password='p')
        FxRate.objects.create(user=self.user, currency='USD', date=date(2026, 1, 1), rate=D('58.00'))
        FxRate.objects.create(user=self.user, currency='USD', date=date(2026, 6, 1), rate=D('56.00'))
        FxRate.objects.create(user=self.user, currency='EUR', date=date(2026, 1, 1), rate=D('63.00'))
        FxRate.objects.create(user=self.other, currency='JPY', date=date(2026, 1, 1), rate=D('0.37'))

    def test_base_currency_converts_to_itself(self):
        self.assertEqual(convert(self.user, D('12.34'), 'PHP', date(2000, 1, 1)), D('12.34'))

    def test_uses_latest_rate_on_or_before_the_date(self):
        book = RateBook(self.user)
        self.assertEqual(book.convert(D('100'), 'USD', date(2026, 5, 31)), D('5800.00'))
        self.assertEqual(book.convert(D('100'), 'USD', date(2026, 6, 1)), D('5600.00'))
        self.assertEqual(book.convert(D('100'), 'USD', date(2027, 1, 1)), D('5600.00'))

    def test_fails_loudly_before_the_first_rate_or_for_unknown_currency(self):
        book = RateBook(self.user)
        with self.assertRaises(MissingRateError):
            book.convert(D('1'), 'USD', date(2025, 12, 31))
        with self.assertRaises(MissingRateError):
            book.convert(D('1'), 'GBP', date(2026, 6, 1))
        # Another user's rate is not visible.
        with self.assertRaises(MissingRateError):
            book.convert(D('1'), 'JPY', date(2026, 6, 1))
        self.assertIsNone(book.try_convert(D('1'), 'GBP', date(2026, 6, 1)))

    def test_cross_rate_pivots_through_base(self):
        # 100 EUR = 6300 PHP = 108.62 USD at 58
        self.assertEqual(RateBook(self.user).convert(D('100'), 'EUR', date(2026, 2, 1), 'USD'), D('108.62'))


class FxRateApiTests(APITestCase):
    def setUp(self):
        self.user = User.objects.create_user(username='u', password='p')
        self.other = User.objects.create_user(username='o', password='p')
        self.url = reverse('fx-rate-list')

    def test_requires_auth(self):
        self.assertEqual(self.client.get(self.url).status_code, status.HTTP_401_UNAUTHORIZED)

    def test_create_list_and_scope(self):
        FxRate.objects.create(user=self.other, currency='USD', date='2026-01-01', rate='1')
        self.client.force_authenticate(user=self.user)
        r = self.client.post(self.url, {'currency': 'usd', 'date': '2026-11-30', 'rate': '58.12'}, format='json')
        self.assertEqual(r.status_code, status.HTTP_201_CREATED, r.data)
        self.assertEqual(r.data['currency'], 'USD')
        self.assertEqual(r.data['base_currency'], 'PHP')
        r = self.client.get(self.url)
        self.assertEqual(len(r.data), 1)

    def test_rejects_duplicates_base_currency_and_non_positive_rates(self):
        self.client.force_authenticate(user=self.user)
        ok = {'currency': 'USD', 'date': '2026-11-30', 'rate': '58'}
        self.assertEqual(self.client.post(self.url, ok, format='json').status_code, 201)
        self.assertEqual(self.client.post(self.url, ok, format='json').status_code, 400)
        self.assertEqual(self.client.post(self.url, {**ok, 'currency': 'PHP'}, format='json').status_code, 400)
        self.assertEqual(self.client.post(self.url, {**ok, 'date': '2026-11-29', 'rate': '0'}, format='json').status_code, 400)
