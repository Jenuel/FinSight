import logging
from functools import lru_cache

import jwt
from django.conf import settings
from django.contrib.auth import get_user_model
from django.contrib.auth.models import AbstractBaseUser
from rest_framework.authentication import BaseAuthentication
from rest_framework.exceptions import AuthenticationFailed

logger = logging.getLogger(__name__)

User = get_user_model()

# Clerk session tokens are about 1 KB and must fit in a browser cookie (4 KB).
# Anything longer is not a Clerk token, and rejecting it before any parsing
# keeps oversized or deeply nested input away from the JSON decoder.
MAX_TOKEN_LENGTH = 4096

# Every token header names a `kid`, and an unknown one makes the client
# refetch Clerk's JWKS. The `kid` is read before the signature is checked, so
# an anonymous caller chooses it: without a cooldown each request with a junk
# kid would cost an outbound HTTPS call and tie up a worker. Clerk rotates
# keys rarely, so waiting up to a minute to pick up a new key is harmless.
JWKS_REFRESH_COOLDOWN_SECONDS = 60

# A slow Clerk must not hold a sync gunicorn worker for PyJWT's default 30 s.
JWKS_FETCH_TIMEOUT_SECONDS = 5

INVALID_TOKEN = "Invalid token."

# Longest exception message written to the log. A token is at most 4 KB, so a
# message quoting part of it could otherwise fill a log line with junk.
MAX_LOGGED_MESSAGE_LENGTH = 200


def _loggable(exc: Exception) -> str:
    """
    An exception message safe to log: control characters escaped, length bounded.

    repr() turns a newline into the two characters \\n, so a message carrying
    attacker input stays on one log line and can't pose as a separate entry.
    """
    return repr(str(exc)[:MAX_LOGGED_MESSAGE_LENGTH])


@lru_cache(maxsize=4)
def _get_jwks_client(jwks_url: str) -> jwt.PyJWKClient:
    """
    Return a cached PyJWKClient for a JWKS URL.

    The client is built once per URL (lru_cache) and caches the fetched key
    set internally (cache_jwk_set) for `lifespan` seconds, so the signing keys
    are fetched once and reused across requests instead of on every request.
    """
    return jwt.PyJWKClient(
        jwks_url,
        cache_keys=True,
        lifespan=3600,
        cooldown_duration=JWKS_REFRESH_COOLDOWN_SECONDS,
        timeout=JWKS_FETCH_TIMEOUT_SECONDS,
    )


class ClerkJWTAuthentication(BaseAuthentication):
    """
    Authenticates requests using a Clerk-issued RS256 JWT passed as:
        Authorization: Bearer <token>

    Verification steps:
    1. Extract the token from the Authorization header and bound its length.
    2. Resolve the signing key from Clerk's (cached) JWKS via the token's kid.
    3. Decode + verify the token: signature, expiry, and issuer (iss).
    4. Verify the authorized party (azp) against the configured allow-list;
       a token without azp fails this check.
    5. Map the Clerk user ID (sub claim) to a local Django User, creating one
       on first login and syncing the email on every login.
    """

    def authenticate_header(self, request):
        """
        Return the WWW-Authenticate header value for rejected requests.

        Without this, DRF cannot build a challenge and downgrades every
        unauthenticated response from 401 to 403, which tells a client it is
        forbidden rather than that it needs to log in.
        """
        return 'Bearer realm="api"'

    def authenticate(self, request):
        auth_header = request.headers.get("Authorization", "")
        if not auth_header.startswith("Bearer "):
            return None  # No token - let DRF fall through to other authenticators

        token = auth_header.split(" ", 1)[1].strip()
        if not token:
            return None
        if len(token) > MAX_TOKEN_LENGTH:
            raise AuthenticationFailed(INVALID_TOKEN)

        jwks_url = getattr(settings, "CLERK_JWKS_URL", "")
        if not jwks_url:
            raise AuthenticationFailed(
                "CLERK_JWKS_URL is not configured in Django settings."
            )

        # Verify signature, expiry, and issuer.
        decode_options = {"verify_aud": False, "require": ["exp", "sub"]}
        decode_kwargs = {"algorithms": ["RS256"], "options": decode_options}

        issuer = getattr(settings, "CLERK_ISSUER", "")
        if issuer:
            decode_kwargs["issuer"] = issuer
            decode_options["verify_iss"] = True

        # The 401 body says only "Invalid token." (or that it expired, which
        # the client can act on). The specific reason goes to the server log:
        # echoing PyJWT's message told a caller which check its forgery failed.
        #
        # PyJWT's messages can quote the token itself: an unknown key id is
        # reported as 'Unable to find a signing key that matches: "<kid>"', and
        # the kid is read before the signature is checked, so an anonymous
        # caller writes it. A kid holding a newline would add a forged line to
        # the log. Log messages through _loggable(), which escapes control
        # characters and bounds the length.
        try:
            # Resolve the signing key from the cached JWKS (fetched once, not per request).
            signing_key = _get_jwks_client(jwks_url).get_signing_key_from_jwt(token)
            payload = jwt.decode(token, signing_key.key, **decode_kwargs)
        except jwt.ExpiredSignatureError:
            raise AuthenticationFailed("Token has expired.")
        except jwt.exceptions.PyJWKClientError as e:
            logger.warning("Clerk JWKS/signing-key lookup failed: %s", _loggable(e))
            raise AuthenticationFailed(
                "Unable to resolve the signing key from Clerk JWKS."
            )
        except jwt.PyJWTError as e:
            logger.info("Rejected a token: %s", _loggable(e))
            raise AuthenticationFailed(INVALID_TOKEN)
        except Exception as e:
            # The token is attacker-controlled input to a JSON and base64
            # decoder. Anything those raise beyond PyJWT's own errors (for
            # example RecursionError on deeply nested JSON) must still end as
            # a 401, not an unhandled 500 with a traceback per request.
            logger.warning("Rejected a token that broke the decoder: %s", type(e).__name__)
            raise AuthenticationFailed(INVALID_TOKEN)

        # Verify the authorized party (azp) against the allow-list, when configured.
        # Clerk recommends this as defense-in-depth against token reuse from an
        # unexpected frontend origin. A token without azp is rejected too: Clerk
        # puts azp on every session token minted in a browser, so one without
        # it was made for some other purpose and has no business here. Production
        # refuses to boot without CLERK_AUTHORIZED_PARTIES (see settings).
        authorized_parties = getattr(settings, "CLERK_AUTHORIZED_PARTIES", [])
        if authorized_parties:
            azp = payload.get("azp")
            if azp not in authorized_parties:
                logger.info("Rejected a token with azp=%r", azp)
                raise AuthenticationFailed(INVALID_TOKEN)

        clerk_user_id = payload.get("sub")
        if not clerk_user_id:
            raise AuthenticationFailed(INVALID_TOKEN)

        email = payload.get("email", "") or ""

        user = self._get_or_sync_user(clerk_user_id, email)
        return (user, token)

    @staticmethod
    def _get_or_sync_user(clerk_user_id: str, email: str) -> AbstractBaseUser:
        """
        Map a Clerk user ID to a local Django User (lazy creation on first
        login), keeping the stored email in sync with the token on each login.
        """
        user, created = User.objects.get_or_create(
            username=clerk_user_id,
            defaults={"email": email},
        )
        if not created and email and user.email != email:
            user.email = email
            user.save(update_fields=["email"])
        return user
