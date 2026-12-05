# Local development

Setting up and running the backend and client on your machine: env files, database choice, ports, CORS and platform quirks.
Read this before starting either server or when a local run fails. Production settings are in [deployment](deployment.md).

## Prerequisites
- Python 3.12 and [`uv`](https://docs.astral.sh/uv/) for `backend/`
- Node.js and npm for `client/`

## Backend
```sh
cd backend
uv sync --frozen
cp .env.example .env        # then set SECRET_KEY
uv run python manage.py migrate
uv run python manage.py runserver   # http://127.0.0.1:8000
```

`backend/.env.example` lists every variable with comments. The ones that matter locally:

| Var | Notes |
|---|---|
| `SECRET_KEY` | required; nothing (not even tests) runs without it |
| `DEBUG` | `True` locally. `False` turns on the production checks (`ALLOWED_HOSTS`, `CLERK_JWKS_URL` required; CORS allow-all refused) |
| `DATABASE_URL` / `DB_HOST` | pick the database (below) |
| `CORS_ALLOWED_ORIGINS`, `CLERK_AUTHORIZED_PARTIES` | must include `http://localhost:3001` and `http://127.0.0.1:3001` (the example file does) |
| `CLERK_JWKS_URL`, `CLERK_ISSUER` | needed for real sign-in in API mode |

### Which database
`config/settings.py` chooses, in order:
1. `DATABASE_URL` if set (any `dj-database-url` URL, e.g. `sqlite:///C:/path/dev.db` or `postgresql://…`)
2. Postgres from `DB_HOST` + `DB_NAME`/`DB_USER`/`DB_PASSWORD`/`DB_PORT`
3. SQLite at `backend/db.sqlite3`

`.env` is loaded with `python-dotenv`, which **does not override variables already set** in the shell. So `DATABASE_URL=sqlite:///… uv run python manage.py runserver` uses that file even when `.env` sets `DB_HOST`.

> If your `.env` points `DB_HOST` at a hosted (production) database, every local `runserver`, `migrate` and plain `manage.py test` touches it. Use `DATABASE_URL=sqlite:///…` for local work and `--settings=config.settings_test` for tests.

## Client
```sh
cd client
npm ci
cp .env.example .env.local   # then fill in
npx next dev -p 3001 --webpack   # http://localhost:3001
```

| Var | Notes |
|---|---|
| `NEXT_PUBLIC_DATA_SOURCE` | `api` to use the backend; unset or `local` for the offline demo (no backend, no Clerk) |
| `NEXT_PUBLIC_API_URL` | `http://127.0.0.1:8000/api`; must end in `/api` |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | required in API mode |
| `CLERK_SECRET_KEY` | server-side only; used by `proxy.ts` |

`NEXT_PUBLIC_*` values are inlined when the dev server or build starts: restart after changing them.

- Port 3001 is fixed in `package.json` (`dev`/`start` scripts).
- **Windows:** Turbopack fails to resolve `next/font/google`. Always pass `--webpack` to `next dev` and `next build`.

## Running both
1. Start the backend on 8000 (above).
2. Set `NEXT_PUBLIC_DATA_SOURCE=api` in `client/.env.local` and start the client on 3001.
3. Open http://localhost:3001 and sign in with Clerk.

Quick checks:
- `curl http://127.0.0.1:8000/api/health/` → `{"status":"healthy"}`
- A request without a token → 401 with an `access-control-allow-origin` header for your origin. If the browser reports a CORS error instead, add the origin to `CORS_ALLOWED_ORIGINS`.

## Docker Compose (local)
`docker-compose.yml` runs Postgres (`db`), the API (`backend`, port 8000, migrates on start) and the web app (`client`, built from `client/Dockerfile`, published on http://localhost:3001). The client image defaults to the offline demo. Set `NEXT_PUBLIC_DATA_SOURCE=api` and a Clerk publishable key in the shell to point it at the backend, then rebuild: `NEXT_PUBLIC_*` values are baked in at build time. The backend's CORS origins and default `CLERK_AUTHORIZED_PARTIES` allow port 3001, so `npm run dev` against the Compose backend works too.
