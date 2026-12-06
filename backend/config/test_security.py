"""
Regression tests for the request-level hardening in SECURITY_AUDIT.md:
throttling (F-05) and DRF's handling of hostile request bodies (F-01).
"""
import bz2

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
