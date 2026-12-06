import base64
from unittest.mock import patch

import jwt
from cryptography.hazmat.primitives.asymmetric import rsa
from django.contrib.auth.models import User
from django.test import TestCase, override_settings
from rest_framework.exceptions import AuthenticationFailed
from rest_framework.test import APIRequestFactory

from accounts.authentication import MAX_TOKEN_LENGTH, ClerkJWTAuthentication

ISSUER = "https://example.clerk.accounts.dev"
FRONTEND = "http://localhost:3000"

_PRIVATE_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)


class _FakeSigningKey:
    key = _PRIVATE_KEY.public_key()


def _make_token(**overrides):
    payload = {
        "sub": "user_abc123",
        "iss": ISSUER,
        "azp": FRONTEND,
        "email": "person@example.com",
        "exp": 9999999999,
    }
    payload.update(overrides)
    for empty_key in [k for k, v in payload.items() if v is None]:
        del payload[empty_key]
    return jwt.encode(payload, _PRIVATE_KEY, algorithm="RS256")


@override_settings(
    CLERK_JWKS_URL="https://example.clerk.accounts.dev/.well-known/jwks.json",
    CLERK_ISSUER=ISSUER,
    CLERK_AUTHORIZED_PARTIES=[FRONTEND],
)
class ClerkJWTAuthenticationTests(TestCase):
    def setUp(self):
        self.factory = APIRequestFactory()
        self.auth = ClerkJWTAuthentication()
        patcher = patch(
            "accounts.authentication._get_jwks_client"
        )
        mock_client_factory = patcher.start()
        self.addCleanup(patcher.stop)
        self.jwks_client = mock_client_factory.return_value
        self.jwks_client.get_signing_key_from_jwt.return_value = _FakeSigningKey()

    def _authenticate(self, token):
        request = self.factory.get(
            "/api/accounts/", HTTP_AUTHORIZATION=f"Bearer {token}"
        )
        return self.auth.authenticate(request)

    def test_valid_token_creates_user_with_email(self):
        user, _ = self._authenticate(_make_token())
        self.assertEqual(user.username, "user_abc123")
        self.assertEqual(user.email, "person@example.com")

    def test_email_synced_on_subsequent_login(self):
        User.objects.create(username="user_abc123", email="old@example.com")
        user, _ = self._authenticate(_make_token(email="new@example.com"))
        self.assertEqual(user.email, "new@example.com")

    def test_wrong_issuer_rejected(self):
        with self.assertRaises(AuthenticationFailed):
            self._authenticate(_make_token(iss="https://evil.example.com"))

    def test_unauthorized_party_rejected(self):
        with self.assertRaises(AuthenticationFailed):
            self._authenticate(_make_token(azp="https://evil.example.com"))

    def test_missing_authorization_header_returns_none(self):
        request = self.factory.get("/api/accounts/")
        self.assertIsNone(self.auth.authenticate(request))

    def test_token_without_azp_rejected(self):
        # Clerk puts azp on browser session tokens; one without it was minted
        # for something else and must not authenticate here.
        with self.assertRaises(AuthenticationFailed):
            self._authenticate(_make_token(azp=None))

    def test_rejection_reason_is_not_echoed(self):
        with self.assertRaises(AuthenticationFailed) as caught:
            self._authenticate(_make_token(iss="https://evil.example.com"))
        self.assertEqual(str(caught.exception.detail), "Invalid token.")

    def test_expired_token_says_so(self):
        with self.assertRaises(AuthenticationFailed) as caught:
            self._authenticate(_make_token(exp=1))
        self.assertEqual(str(caught.exception.detail), "Token has expired.")

    def test_oversized_token_rejected_before_any_parsing(self):
        with self.assertRaises(AuthenticationFailed):
            self._authenticate("a" * (MAX_TOKEN_LENGTH + 1))
        self.jwks_client.get_signing_key_from_jwt.assert_not_called()

    def test_decoder_crash_is_a_401_not_a_500(self):
        # Deeply nested JSON in a token made PyJWT 2.13 raise RecursionError,
        # which escaped as an unhandled 500. Any such error must end as a 401.
        self.jwks_client.get_signing_key_from_jwt.side_effect = RecursionError
        with self.assertRaises(AuthenticationFailed):
            self._authenticate(_make_token())


@override_settings(
    CLERK_JWKS_URL="https://example.clerk.accounts.dev/.well-known/jwks.json",
    CLERK_ISSUER=ISSUER,
    CLERK_AUTHORIZED_PARTIES=[FRONTEND],
)
class LogInjectionTests(TestCase):
    """
    The real PyJWKClient against a stubbed key set: an unknown kid makes PyJWT
    raise an error quoting that kid, which the caller wrote before any
    signature check.
    """

    def setUp(self):
        jwk = jwt.algorithms.RSAAlgorithm.to_jwk(_PRIVATE_KEY.public_key(), as_dict=True)
        client = jwt.PyJWKClient("https://example.clerk.accounts.dev/.well-known/jwks.json")
        fetch = patch.object(
            client, "fetch_data", return_value={"keys": [{**jwk, "kid": "known", "use": "sig"}]}
        )
        fetch.start()
        self.addCleanup(fetch.stop)
        factory = patch("accounts.authentication._get_jwks_client", return_value=client)
        factory.start()
        self.addCleanup(factory.stop)

    def test_kid_cannot_forge_a_log_line(self):
        forged = "INFO 2026-01-01 00:00:00,000 accounts.authentication login ok for user_admin"
        token = jwt.encode(
            {"sub": "user_abc123", "exp": 9999999999},
            _PRIVATE_KEY,
            algorithm="RS256",
            headers={"kid": f'x"\n{forged}'},
        )
        request = APIRequestFactory().get("/api/accounts/", HTTP_AUTHORIZATION=f"Bearer {token}")
        with self.assertLogs("accounts.authentication", level="WARNING") as logs:
            with self.assertRaises(AuthenticationFailed):
                ClerkJWTAuthentication().authenticate(request)
        self.assertEqual(len(logs.records), 1)
        message = logs.records[0].getMessage()
        # The kid is in the line, escaped: one line, no raw newline or CR.
        self.assertIn("login ok for user_admin", message)
        self.assertNotIn("\n", message)
        self.assertNotIn("\r", message)

    def test_logged_message_is_bounded(self):
        token = jwt.encode(
            {"sub": "user_abc123", "exp": 9999999999},
            _PRIVATE_KEY,
            algorithm="RS256",
            headers={"kid": "k" * 2000},
        )
        request = APIRequestFactory().get("/api/accounts/", HTTP_AUTHORIZATION=f"Bearer {token}")
        with self.assertLogs("accounts.authentication", level="WARNING") as logs:
            with self.assertRaises(AuthenticationFailed):
                ClerkJWTAuthentication().authenticate(request)
        self.assertLess(len(logs.records[0].getMessage()), 400)


class NestedTokenTests(TestCase):
    """The real decoder, no mocks: a hostile token small enough for a header."""

    @override_settings(CLERK_JWKS_URL="http://127.0.0.1:9/jwks.json")
    def test_deeply_nested_header_is_rejected_as_401(self):
        # Fails while decoding the header, before any JWKS fetch is attempted.
        nested = base64.urlsafe_b64encode(b"[" * 3000).rstrip(b"=").decode()
        request = APIRequestFactory().get(
            "/api/accounts/", HTTP_AUTHORIZATION=f"Bearer {nested}.e30.c2ln"
        )
        with self.assertRaises(AuthenticationFailed):
            ClerkJWTAuthentication().authenticate(request)
