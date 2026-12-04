# Security notes

How the API protects data: authentication, per-user isolation, input validation, secrets handling, transport hardening, and the known risks still open.
Read this before changing auth, settings, serializers or anything that crosses user boundaries. The token flow is in [authentication](authentication.md).

## Isolation between users
- Every endpoint except health requires a verified Clerk JWT ([authentication](authentication.md#how-a-token-is-verified)).
- Each viewset filters its queryset to the caller (`user=` or `account__user=`), so another user's object gives `404`, the same as a missing one.
- Writes that refer to accounts or securities check ownership in the serializer or service (`OwnedAccountField`, `validate_account`, `_owned`).
- Ledger invariants are enforced on the server: transactions only on ledger accounts, transfer and trade rows locked against single-row edits, `balance` read-only, and bulk ORM writes that would skip the balance update blocked (`LedgerBypassError`).

## Input validation
- Every request body goes through a DRF serializer: types, required fields, enum choices, string lengths, decimal digits and places, ISO 4217 format, and per-user uniqueness (FX rate per day, price per day, valuation per day, symbol per exchange).
- Business rules are checked in service functions (`transactions/services.py`, `investments/services.py`) inside a database transaction.
- Query-parameter filters that take a UUID or date are parsed before they reach the database; a malformed value is a `400`. The ORM parameterises every query, so filters can't inject SQL.
- Free text (`description`, `note`, `category`, `name`) is stored as sent and returned as JSON. Escaping it when rendering is the client's job (React does this by default).

## Rate limiting
None. DRF throttling isn't configured, and nothing limits request rates or body sizes beyond Django's defaults (2.5 MB in memory for non-file bodies). An authenticated user can make unlimited requests, including the expensive `net-worth` and `holdings`. `TODO: confirm` whether throttling (for example DRF's `UserRateThrottle`) or a limit at the platform edge is wanted.

## Secrets
- `SECRET_KEY` has no fallback: the app refuses to start without it, because the old hard-coded default is public in git history. Render generates it (`generateValue: true`).
- Every other secret (`DATABASE_URL`, Clerk settings) is a platform variable (`sync: false` in `render.yaml`, `${VAR:?}` in `docker-compose.prod.yml`) and never committed. `.env` files are git-ignored; only `.env.example` and `.env.production.example`, which hold placeholders, are tracked.
- The API stores no passwords or card numbers. Credentials live in Clerk. The only personal data is the email from the token (when present) and the user's own finance records.
- `render.yaml` notes that a production database password was once stored in plaintext on a developer machine and must be rotated ([known issues](../known-issues.md)).

## Transport and headers (when `DEBUG=False`)
- The settings refuse to start without `ALLOWED_HOSTS` and `CLERK_JWKS_URL`, or with `CORS_ALLOW_ALL_ORIGINS=True`.
- HTTP redirects to HTTPS (`SECURE_SSL_REDIRECT`; TLS ends at the platform proxy, and `X-Forwarded-Proto` is trusted). HSTS is on for one year with subdomains and preload. Cookies are `Secure`. `X-Frame-Options: DENY` and `nosniff` are set.
- CORS allows only the listed origins, without credentials. The API uses no cookies, so CSRF doesn't apply to it; only the admin form uses CSRF.
- CI runs `manage.py check --deploy --fail-level WARNING` with production-like settings, so a weakened default fails the build.

## Django admin
`/admin/` is mounted in every environment and uses Django's username and password login, for staff users only. Clerk-created users have no password and can't log in there. The admin can't edit `balance` or a transaction's transfer fields. For transactions, the bulk "delete selected" action is removed and deletes go through `delete()` one row at a time, so balances stay right. `TODO: confirm` whether the admin should be reachable on the public production host, or limited by IP, or turned off.

## Known risks
Found while writing these docs; each was reproduced against the running API. Fixes are tracked in [known issues](../known-issues.md).

| Risk | Impact | Where |
|---|---|---|
| Clients can set `is_backdated` on any of their transactions | A client can hide its own rows from a reconciliation's expected balance (by design: it is the user's statement about the row) | `TransactionSerializer` |
| `azp` is only checked when the token has an `azp` claim | A Clerk token without `azp`, from the same instance, is accepted from any origin | `ClerkJWTAuthentication` |
| 401 messages include PyJWT's reason (`Invalid token: …`) | Minor information disclosure | `ClerkJWTAuthentication` |
| No rate limiting | Resource exhaustion by an authenticated user | settings |
| No audit log | Changes can't be traced after the fact | — |
