"""
Throttles beyond DRF's anon/user defaults (rates in settings.REST_FRAMEWORK).
"""
from rest_framework.throttling import UserRateThrottle


class ReportsRateThrottle(UserRateThrottle):
    """
    A tighter per-user limit for net-worth and holdings: each call loads and
    values the user's whole ledger, so they cost far more than a list or a
    write. Applied on top of the general `user` limit, not instead of it.
    """
    scope = 'reports'
