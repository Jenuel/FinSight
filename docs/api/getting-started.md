# Getting started with the API

How to install, configure and run the FinSight API locally and in production, and how to run its tests.
It includes the full reference of every environment variable the backend reads. The client side and local troubleshooting are covered in [local development](../local-dev.md).

## Prerequisites
| Need | Version | Notes |
|---|---|---|
| Python | 3.12+ (`requires-python = ">=3.12"`) | the Docker image uses `python:3.12-slim` |
| [uv](https://docs.astral.sh/uv/) | any recent; the image pins 0.9.18 | installs the locked dependencies from `backend/uv.lock` |
| Database | none locally (SQLite); PostgreSQL in production | the image ships `psycopg2-binary`; CI tests against Postgres 16 |
| Clerk application | — | only to call the API with real tokens; tests don't need it |

## Local setup
All commands run from `backend/`.

```sh
uv sync --frozen                    # install exactly what uv.lock pins
cp .env.example .env                # then set SECRET_KEY (see below)
uv run python manage.py migrate     # create the schema
uv run python manage.py runserver   # http://127.0.0.1:8000
```

Generate a secret key with:

```sh
python -c "import secrets; print(secrets.token_urlsafe(50))"
```

Check it's up:

```sh
curl http://127.0.0.1:8000/api/health/
# {"status":"healthy"}
```

To call authenticated endpoints you need a Clerk token; see [authentication](authentication.md#getting-a-token). To use the Django admin, create a staff user with `uv run python manage.py createsuperuser`.

> **Database warning.** With neither `DATABASE_URL` nor `DB_HOST` set, Django uses `backend/db.sqlite3`. If your `.env` sets `DB_HOST` to a hosted database, every `migrate`, `runserver` and plain `manage.py test` runs against it. For local work, set `DATABASE_URL=sqlite:///…` in the shell; it wins over `.env`. Details: [local-dev](../local-dev.md#which-database).

### Migrations
- Apply: `uv run python manage.py migrate`.
- After changing a model, create the migration in the same change: `uv run python manage.py makemigrations`. CI fails when one is missing.
- In production, migrations run once per deploy: the `migrate` service in `docker-compose.prod.yml`, or on Render's free plan `backend/scripts/render-start.sh`, which migrates and then starts gunicorn (free plans have no pre-deploy step, and run a single instance, so nothing races). The image's default command never migrates.

### Seed data
The backend has no seed command or fixtures. A new user starts with no data; Django creates their user record on their first authenticated request. Create data through the API. The web app's offline demo has its own seed data in the browser; it is never loaded into the backend.

## Environment variables
Read by `backend/config/settings.py` from the process environment, then from `backend/.env`, which does not override variables already set. `backend/.env.example` has commented placeholders.

| Name | Purpose | Required | Default | Example |
|---|---|---|---|---|
| `SECRET_KEY` | Django signing key | **always**: the app refuses to start without it | — | `wJ3k…` (50 random chars) |
| `DEBUG` | development mode; `true`, `1` or `t` (any case) turns it on | no | `False` | `True` locally only |
| `ALLOWED_HOSTS` | comma-separated host names the API answers to; on Render, `RENDER_EXTERNAL_HOSTNAME` is added automatically | **when `DEBUG=False`** | empty | `api.example.com` |
| `LOG_LEVEL` | root log level | no | `INFO` | `WARNING` |
| `ADMIN_ENABLED` | serve the Django admin at `/admin/` | no | `True` when `DEBUG` is on, else `False` | `True` only while needed |
| `ADMIN_LOGIN_MAX_FAILURES` | failed admin passwords before a username is locked | no | `5` | `5` |
| `ADMIN_LOGIN_LOCKOUT_SECONDS` | how long that lock lasts | no | `900` | `900` |
| `CORS_ALLOW_ALL_ORIGINS` | allow browser calls from any origin | no; refused when `DEBUG=False` | `False` | `True` locally |
| `CORS_ALLOWED_ORIGINS` | comma-separated origins allowed to call the API from a browser | in production, yes (the web app's origin) | empty | `https://app.example.com` |
| `CSRF_TRUSTED_ORIGINS` | origins trusted for the Django admin's login form behind HTTPS; on Render, `RENDER_EXTERNAL_URL` is added automatically | only for the admin | empty | `https://api.example.com` |
| `CLERK_JWKS_URL` | Clerk key set used to verify tokens | **when `DEBUG=False`**; without it every authenticated request fails | empty | `https://your-app.clerk.accounts.dev/.well-known/jwks.json` |
| `CLERK_ISSUER` | expected `iss` claim; when empty, the issuer isn't checked | **when `DEBUG=False`**; the app refuses to start without it | empty | `https://your-app.clerk.accounts.dev` |
| `CLERK_AUTHORIZED_PARTIES` | comma-separated allowed `azp` origins; a token without `azp` is rejected; when empty, `azp` isn't checked | **when `DEBUG=False`**; the app refuses to start without it | empty | `https://app.example.com` |
| `THROTTLE_ANON_RATE`, `THROTTLE_USER_RATE`, `THROTTLE_REPORTS_RATE` | request limits ([security](security.md#rate-limiting)) | no | `60/min`, `600/min`, `60/min` | `120/min` |
| `DATABASE_URL` | database connection URL; wins over `DB_*` | in production, yes | — (falls back to `DB_*`, then SQLite) | `postgresql://USER:PASSWORD@HOST:5432/postgres?sslmode=require` |
| `DB_HOST` | Postgres host; when set (and `DATABASE_URL` isn't), Postgres is built from the `DB_*` vars | no | — | `db.example.com` |
| `DB_NAME` | Postgres database | no | `postgres` | `postgres` |
| `DB_USER` | Postgres user | no | `postgres` | `finsight` |
| `DB_PASSWORD` | Postgres password | no | empty | (secret) |
| `DB_PORT` | Postgres port | no | `5432` | `5432` |
| `PORT` | port gunicorn binds to in the Docker image | no | `8000` | `8000` |

With `DEBUG=False` the settings also turn on HTTPS hardening: they redirect HTTP to HTTPS, trust `X-Forwarded-Proto` from the proxy, set secure cookies, send HSTS for one year with preload, and set `X-Frame-Options: DENY`. Production values per platform: [deployment](../deployment.md#backend-env-vars-production).

The base currency is fixed in code (`BASE_CURRENCY = 'PHP'` in `config/settings.py`), not read from the environment.

## Running
| Mode | Command | Notes |
|---|---|---|
| Development | `uv run python manage.py runserver` | auto-reload; never use it in production |
| Production | `gunicorn config.wsgi:application --bind 0.0.0.0:${PORT:-8000} --workers 3 --timeout 60 --access-logfile - --error-logfile -` | the Docker image's `CMD`; runs as a non-root user |
| Docker (dev) | `docker compose up db backend` from the repo root | Postgres + API on port 8000; migrates on start. Name the services: the web-app service can't build yet ([known issues](../known-issues.md)) |
| Docker (prod) | `docker compose --env-file .env.production -f docker-compose.prod.yml up -d` | see [deployment](../deployment.md#docker-host-docker-composeprodyml) |

Build the image alone with `docker build -t finsight-backend backend/`. The build runs `collectstatic` with a placeholder secret that is used only during the build.

## Tests
```sh
# All tests: in-memory SQLite, fast password hashing, no Postgres or Clerk needed
SECRET_KEY=x DEBUG=True uv run python manage.py test --settings=config.settings_test

# One module
SECRET_KEY=x DEBUG=True uv run python manage.py test transactions.test_transfers --settings=config.settings_test

# Missing-migration check (CI runs this)
SECRET_KEY=x DEBUG=True uv run python manage.py makemigrations --check --dry-run --settings=config.settings_test
```

Tests force or mock authentication, so no Clerk account is needed. What CI runs, and where tests live: [testing](../testing.md).
