"""
Password login for the Django admin, with a lockout after repeated failures.

The API never uses this: it authenticates with Clerk JWTs
(accounts/authentication.py). Only the admin's username and password form
reaches it, and that form is a plain Django view, outside DRF's throttles.
Without a limit it would accept guesses as fast as the workers can hash them,
against accounts that can read every user's ledger.
"""
import hashlib
import logging

from django.conf import settings
from django.contrib.auth.backends import ModelBackend
from django.core.cache import cache

logger = logging.getLogger(__name__)


def _failures_key(username):
    # Hashed: a username is caller-supplied text, and cache keys must be short
    # and free of control characters (memcached refuses them).
    digest = hashlib.sha256(str(username).encode('utf-8', 'surrogatepass')).hexdigest()
    return f'admin-login-failures:{digest}'


class LockoutModelBackend(ModelBackend):
    """
    ModelBackend that refuses a username after ADMIN_LOGIN_MAX_FAILURES failed
    passwords within ADMIN_LOGIN_LOCKOUT_SECONDS, even with the right password.

    Keyed on the username, not the client IP: behind the platform proxy the
    address Django sees is the proxy's, and a spoofable X-Forwarded-For would
    let a guesser rotate keys. The cost is that a guesser can keep a known
    staff username locked out; the lockout lifts by itself when the window
    ends.

    The count lives in the default cache, which is per process unless a shared
    cache (Redis) is configured: with N gunicorn workers a guesser gets at
    most N times the limit per window. That still turns an unbounded guess
    rate into a few dozen guesses per quarter hour.
    """

    def authenticate(self, request, username=None, password=None, **kwargs):
        if username is None:
            username = kwargs.get(self._username_field())
        key = _failures_key(username)
        if cache.get(key, 0) >= settings.ADMIN_LOGIN_MAX_FAILURES:
            # %r: the username is caller-supplied, keep it on one log line.
            logger.warning('Refused an admin login for locked-out username %r', username)
            return None

        user = super().authenticate(request, username=username, password=password, **kwargs)
        if user is None:
            # add() starts the window on the first failure; incr() doesn't move it.
            cache.add(key, 0, settings.ADMIN_LOGIN_LOCKOUT_SECONDS)
            try:
                failures = cache.incr(key)
            except ValueError:
                # The entry expired between add() and incr(): start again.
                cache.set(key, 1, settings.ADMIN_LOGIN_LOCKOUT_SECONDS)
                failures = 1
            if failures == settings.ADMIN_LOGIN_MAX_FAILURES:
                logger.warning('Locked out admin logins for username %r after %d failures', username, failures)
        else:
            cache.delete(key)
        return user

    @staticmethod
    def _username_field():
        from django.contrib.auth import get_user_model

        return get_user_model().USERNAME_FIELD
