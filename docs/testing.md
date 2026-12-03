# Testing and CI

How to run the checks locally, where the backend tests live, and what CI runs on every push and pull request.
Read this before running or adding tests, or when CI fails.

## Backend
Run from `backend/`.

```sh
# Fast, local, no Postgres: in-memory SQLite + MD5 hasher (config/settings_test.py)
SECRET_KEY=x DEBUG=True uv run python manage.py test --settings=config.settings_test

# One app or test
SECRET_KEY=x DEBUG=True uv run python manage.py test transactions.test_transfers --settings=config.settings_test

# Missing-migration check
SECRET_KEY=x DEBUG=True uv run python manage.py makemigrations --check --dry-run --settings=config.settings_test
```

- Plain `manage.py test` (no `--settings`) uses whatever database `.env` selects; see [local-dev](local-dev.md#which-database).
- Tests are Django `TestCase`s in each app: `tests.py` plus focused files (`accounts/test_authentication.py`, `accounts/test_ledger.py`, `transactions/test_transfers.py`, `reconciliation/test_adjustments.py`).
- Auth is forced or mocked in tests (`APIClient.force_authenticate`, patched JWKS). No test needs a Clerk account.
- A model change needs a migration in the same change; CI fails otherwise.
- Ledger drift on real data: `uv run python manage.py verify_balances [--fix] [--user NAME]`.

## Client
Run from `client/`.

```sh
npx tsc --noEmit        # typecheck
npx eslint .            # lint (same as npm run lint)
npx next build --webpack
```

There is no client test suite. To check the API layer against the real backend without Clerk, replay requests with DRF's `APIClient` and `force_authenticate` against a scratch database (`DATABASE_URL=sqlite:///…`).

## CI (`.github/workflows/ci.yml`)
Runs on pushes to `main` and on every pull request.

| Job | Steps |
|---|---|
| Backend | Postgres 16 service → `uv sync --frozen` → `migrate` → `manage.py test` → `check --deploy --fail-level WARNING` with production-like env → `makemigrations --check` |
| Web app | `npm ci` → `npm run lint` → `npx tsc --noEmit` → `npm run build` |
| Dependency audit | `npm audit --audit-level=high` → `pip-audit --strict` on the locked Python deps |

`check --deploy` is what enforces the safe-by-default settings: it fails if `DEBUG`, wildcard hosts, permissive CORS or missing TLS/HSTS hardening sneak in.

The web-app and npm-audit steps currently run in the wrong directory; see [known-issues](known-issues.md).
