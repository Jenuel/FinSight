import importlib

from django.contrib.auth import authenticate
from django.contrib.auth.models import User
from django.core.cache import cache
from django.test import RequestFactory, TestCase, override_settings
from django.urls import Resolver404, clear_url_caches, resolve

import config.urls


@override_settings(ADMIN_LOGIN_MAX_FAILURES=3, ADMIN_LOGIN_LOCKOUT_SECONDS=60)
class AdminLoginLockoutTests(TestCase):
    def setUp(self):
        cache.clear()
        self.addCleanup(cache.clear)
        User.objects.create_user(username='staff', password='right-password', is_staff=True)
        self.request = RequestFactory().post('/admin/login/')

    def login(self, password, username='staff'):
        return authenticate(self.request, username=username, password=password)

    def test_right_password_logs_in(self):
        self.assertIsNotNone(self.login('right-password'))

    def test_locked_after_max_failures_even_with_the_right_password(self):
        for _ in range(3):
            self.assertIsNone(self.login('wrong'))
        with self.assertLogs('accounts.backends', level='WARNING'):
            self.assertIsNone(self.login('right-password'))

    def test_success_before_the_limit_resets_the_count(self):
        for _ in range(2):
            self.login('wrong')
        self.assertIsNotNone(self.login('right-password'))
        for _ in range(2):
            self.login('wrong')
        self.assertIsNotNone(self.login('right-password'))

    def test_lockout_is_per_username(self):
        User.objects.create_user(username='other', password='other-password', is_staff=True)
        for _ in range(3):
            self.login('wrong')
        self.assertIsNotNone(self.login('other-password', username='other'))

    def test_unknown_usernames_count_too(self):
        # Otherwise a guesser could tell real usernames from unknown ones by
        # which ones ever lock.
        for _ in range(3):
            self.login('wrong', username='nobody')
        with self.assertLogs('accounts.backends', level='WARNING'):
            self.assertIsNone(self.login('anything', username='nobody'))


class AdminMountTests(TestCase):
    """/admin/ exists only when ADMIN_ENABLED is set."""

    def _reload_urls(self):
        importlib.reload(config.urls)
        clear_url_caches()

    def tearDown(self):
        # Back to the URLconf the rest of the suite was loaded with.
        self._reload_urls()

    def test_admin_is_a_404_when_disabled(self):
        with override_settings(ADMIN_ENABLED=False):
            self._reload_urls()
            with self.assertRaises(Resolver404):
                resolve('/admin/login/')

    def test_admin_is_served_when_enabled(self):
        with override_settings(ADMIN_ENABLED=True):
            self._reload_urls()
            # Resolved, not requested: rendering the page needs collectstatic.
            self.assertEqual(resolve('/admin/login/').url_name, 'login')
