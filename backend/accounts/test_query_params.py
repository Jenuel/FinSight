from django.contrib.auth.models import User
from django.urls import reverse
from rest_framework.test import APITestCase


class MalformedFilterTests(APITestCase):
    """A malformed UUID or date in a list filter is a 400 naming the parameter, not a 500."""

    CASES = [
        ('transaction-list', 'account', 'abc'),
        ('transaction-list', 'start_date', 'yesterday'),
        ('transaction-list', 'end_date', '2026-13-01'),
        ('transaction-list', 'reconciliation_session', 'abc'),
        ('transaction-list', 'transfer_group', 'abc'),
        ('valuation-list', 'account', 'abc'),
        ('price-list', 'security', 'abc'),
        ('investment-transaction-list', 'account', 'abc'),
        ('investment-transaction-list', 'security', 'abc'),
        ('reconciliation-list', 'account', 'abc'),
        ('holdings', 'account', 'abc'),
    ]

    def setUp(self):
        self.client.force_authenticate(User.objects.create_user(username='u', password='p'))

    def test_malformed_filters_are_400(self):
        for route, param, value in self.CASES:
            with self.subTest(route=route, param=param):
                r = self.client.get(reverse(route), {param: value})
                self.assertEqual(r.status_code, 400)
                self.assertIn(param, r.data)

    def test_well_formed_and_empty_filters_still_work(self):
        for route, param, _ in self.CASES:
            value = '2026-01-31' if 'date' in param else '00000000-0000-0000-0000-000000000001'
            with self.subTest(route=route, param=param):
                self.assertEqual(self.client.get(reverse(route), {param: value}).status_code, 200)
                self.assertEqual(self.client.get(reverse(route), {param: ''}).status_code, 200)
