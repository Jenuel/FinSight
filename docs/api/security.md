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
DRF throttling is on (`REST_FRAMEWORK` in `backend/config/settings.py`). Over the limit, a request gets `429 Too Many Requests` with a `Retry-After` header.

| Scope | Applies to | Default | Env var |
|---|---|---|---|
| `anon` | requests without a valid token, per IP | 60/min | `THROTTLE_ANON_RATE` |
| `user` | every authenticated request, per user | 600/min | `THROTTLE_USER_RATE` |
| `reports` | `net-worth` and `holdings`, per user, on top of `user` | 60/min | `THROTTLE_REPORTS_RATE` |

`/api/health/` is exempt, so platform probes never get a `429`. Counters live in Django's default cache, which is per process, so with three gunicorn workers the effective limit is up to three times these rates. Use a shared cache such as Redis if exact limits matter. Body sizes are limited only by Django's default (2.5 MB in memory for non-file bodies).

## Secrets
- `SECRET_KEY` has no fallback: the app refuses to start without it, because the old hard-coded default is public in git history. Render generates it (`generateValue: true`).
- Every other secret (`DATABASE_URL`, Clerk settings) is a platform variable (`sync: false` in `render.yaml`, `${VAR:?}` in `docker-compose.prod.yml`) and never committed. `.env` files are git-ignored; only `.env.example` and `.env.production.example`, which hold placeholders, are tracked.
- The API stores no passwords or card numbers. Credentials live in Clerk. The only personal data is the email from the token (when present) and the user's own finance records.
- `render.yaml` notes that a production database password was once stored in plaintext on a developer machine and must be rotated ([known issues](../known-issues.md)).

## Transport and headers (when `DEBUG=False`)
- The settings refuse to start without `ALLOWED_HOSTS`, `CLERK_JWKS_URL`, `CLERK_ISSUER` and `CLERK_AUTHORIZED_PARTIES`, or with `CORS_ALLOW_ALL_ORIGINS=True`.
- HTTP redirects to HTTPS (`SECURE_SSL_REDIRECT`; TLS ends at the platform proxy, and `X-Forwarded-Proto` is trusted). HSTS is on for one year with subdomains and preload. Cookies are `Secure`. `X-Frame-Options: DENY` and `nosniff` are set.
- CORS allows only the listed origins, without credentials. The API uses no cookies, so CSRF doesn't apply to it; only the admin form uses CSRF.
- CI runs `manage.py check --deploy --fail-level WARNING` with production-like settings, so a weakened default fails the build.

## Django admin
`/admin/` uses Django's username and password login, for staff users only, onto every user's data. It is mounted only when `ADMIN_ENABLED` is on: by default with `DEBUG=True`, off in production (`render.yaml` and `docker-compose.prod.yml` set `False`). Turn it on only while you need it, ideally with `/admin/` limited by IP at the platform edge. Off, `/admin/` is a plain 404.

The login locks a username after `ADMIN_LOGIN_MAX_FAILURES` (default 5) failed passwords for `ADMIN_LOGIN_LOCKOUT_SECONDS` (default 900), even if the next password is right (`accounts/backends.py`). The count is keyed on the username, since the client IP behind the proxy can't be trusted, and lives in the per-process cache, so with N workers a guesser gets up to N times the limit. Clerk-created users have no password and can't log in there. The admin can't edit `balance` or a transaction's transfer fields. For transactions, the bulk "delete selected" action is removed and deletes go through `delete()` one row at a time, so balances stay right.

## Known risks
Found while writing these docs; each was reproduced against the running API. Fixes are tracked in [known issues](../known-issues.md).

| Risk | Impact | Where |
|---|---|---|
| Clients can set `is_backdated` on any of their transactions | A client can hide its own rows from a reconciliation's expected balance (by design: it is the user's statement about the row) | `TransactionSerializer` |
| No audit log | Changes can't be traced after the fact | — |
