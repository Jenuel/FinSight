# Authentication and authorization

How API callers authenticate (Clerk-issued JWTs as Bearer tokens), how to get and refresh a token, and how access is limited to each user's own data.
The web app's sign-in screens and modes are covered in [auth](../auth.md); this page is the API contract.

## Method
Every endpoint except `GET /api/health/` requires a **Clerk session token**: an RS256-signed JWT sent as a Bearer token. The API has no login endpoint, no sessions or cookies, no API keys and no OAuth flow. Clerk handles sign-in, and the API only verifies the token Clerk issued.

```http
Authorization: Bearer eyJhbGciOiJSUzI1NiIsImtpZCI6Imluc18yYWJj...
```

Other headers:

| Header | When |
|---|---|
| `Content-Type: application/json` | requests with a body |
| `Accept: application/json` | optional; without it a browser `GET` gets DRF's HTML page |

## Getting a token
- **From the web app:** `useAppAuth().getToken()` (`client/lib/auth.tsx`), which wraps Clerk's `getToken()`. `ApiService` attaches it to every request.
- **For manual testing (curl):** sign in to the web app in API mode, open the browser console and run `await window.Clerk.session.getToken()`. Clerk session tokens are short-lived (60 seconds by default), so get a fresh one right before each call.
- **In backend tests:** no token needed; tests use `APIClient.force_authenticate(user)` or mock the JWKS lookup (`backend/accounts/test_authentication.py`).

```sh
API=http://127.0.0.1:8000/api
TOKEN=eyJhbGciOiJSUzI1NiIs...   # from the console, see above
curl -s "$API/accounts/" -H "Authorization: Bearer $TOKEN"
```

## Refreshing a token
The API has no refresh endpoint. Clerk's frontend SDK renews session tokens itself; ask it for a new one with `getToken()`. Because tokens expire quickly, a request can reach the API just after its token expired. The web app handles that like this:

1. On a `401`, ask Clerk for a fresh token with `getToken({ skipCache: true })`.
2. Retry the request once. A rejected token is refused before the view runs, so retrying even a `POST` can't record anything twice.
3. If the retry also gets `401`, treat the session as over and send the user to sign in again.

## How a token is verified
`ClerkJWTAuthentication` (`backend/accounts/authentication.py`) checks, in order:

1. The header starts with `Bearer ` (case-sensitive). Anything else counts as no credentials. A token longer than 4,096 characters is rejected before it is parsed.
2. The signing key matches the token's `kid` in the key set at `CLERK_JWKS_URL`. The key set is cached per worker for 1 hour. An unknown `kid` refetches the key set at most once a minute (the fetch times out after 5 s), so junk `kid`s can't make the API call Clerk on every request.
3. The signature is RS256 and the claims `exp` and `sub` are present; `exp` must be in the future. Audience (`aud`) is not checked.
4. `iss` equals `CLERK_ISSUER`. The variable is required when `DEBUG=False`; locally, leaving it empty skips this check.
5. `azp` (the origin the token was issued for) is in `CLERK_AUTHORIZED_PARTIES`; a token without `azp` fails. The variable is required when `DEBUG=False`; locally, leaving it empty skips this check.
6. The Django user with `username = sub` is found, or created on first use. If the token has an `email` claim, the stored email is updated to match it.

Clerk's default session token has no `email` claim, so stored emails stay empty unless the Clerk instance adds that claim. `TODO: confirm` whether the production Clerk instance customises its session token. Nothing in the API depends on the email.

### Authentication errors
Every failure returns **`401 Unauthorized`** with `WWW-Authenticate: Bearer realm="api"` and a `detail` message:

| `detail` | Cause |
|---|---|
| `Authentication credentials were not provided.` | no `Authorization` header, or not in `Bearer <token>` form |
| `Token has expired.` | `exp` is in the past: get a fresh token and retry |
| `Invalid token.` | anything else wrong with the token: not a JWT, too long, bad signature, wrong `iss`, missing or unlisted `azp`, no `exp` or `sub`. The reason is logged on the server, not returned, so a caller can't learn which check a forged token failed. |
| `Unable to resolve the signing key from Clerk JWKS.` | key set unreachable, or no key matches `kid`; the server logs a warning |
| `CLERK_JWKS_URL is not configured in Django settings.` | server misconfiguration (only possible with `DEBUG=True`) |

```json
{ "detail": "Token has expired." }
```

The API never returns `403` for a missing or bad token; it returns `401` so clients know to sign in again.

## Authorization model
There are **no roles or permissions** in the API. Every authenticated user can do everything, but only to **their own data**:

- Every list and detail query is filtered to the caller's rows (`get_queryset()` in each viewset). Another user's object returns **`404`**, the same as one that doesn't exist, so the API never confirms that an ID exists.
- Writes that refer to an account or security check that it belongs to the caller. Depending on the endpoint, a foreign ID gets one of these `400` messages: `Account not found.`, `You do not have permission to access this account.`, `Security not found.`, or the same `Invalid pk "…" - object does not exist.` as an unknown ID. Exact messages are in the [reference](README.md#endpoint-index).
- A transaction's `reconciliation_session` is read-only, so it can't point at another user's session.

The **Django admin** (`/admin/`) is separate. It uses Django's own username and password login with a session cookie, for users with `is_staff`, which you create with `createsuperuser`. Users created from Clerk tokens have no password and can't sign in there.
