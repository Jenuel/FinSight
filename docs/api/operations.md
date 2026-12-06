# Operations

How the API runs in production: background work and integrations, the build and deploy pipeline, the health check, logging, monitoring and scaling.
The step-by-step platform setup (Render, Docker host) and production env values are in [deployment](../deployment.md); this page explains how the running service behaves.

## Background jobs, webhooks and integrations
| Kind | What exists |
|---|---|
| Background jobs, queues, schedulers | **None.** No Celery, cron or task queue. All work happens inside the request |
| Webhooks | **None**, in or out. Clerk webhooks aren't used: users are created on their first authenticated request |
| Outbound calls | One: fetching Clerk's key set (`CLERK_JWKS_URL`) over HTTPS, at most once an hour per gunicorn worker, plus whenever a token names an unknown key |
| Market data, FX feeds | **None.** Prices and rates are typed in by users |
| Database | PostgreSQL (Supabase in production) through `DATABASE_URL`; connections reused for 600 s, with health checks |

If Clerk's key endpoint is unreachable and the cached keys don't match, requests fail with `401 Unable to resolve the signing key from Clerk JWKS.` and the server logs a warning.

### Management commands
Run from `backend/` (in production, as a one-off job in the container: `python manage.py …`).

| Command | Purpose |
|---|---|
| `migrate` | apply migrations; runs automatically before each deploy |
| `verify_balances` | checks every account's stored `balance` against `opening_balance` + its transactions; exits `1` and lists any drift |
| `verify_balances --fix` | also rewrites drifted balances, under row locks |
| `verify_balances --user <clerk-user-id>` | limit to one user (the `username`, which is the Clerk user ID) |
| `createsuperuser` | a staff login for `/admin/` (served only with `ADMIN_ENABLED=True`) |

Drift should be impossible through the API; it can only come from raw SQL, a data migration or a partial restore. `TODO: confirm` whether `verify_balances` is scheduled anywhere. Nothing in the repository schedules it.

## Build and deploy
1. **Image:** `backend/Dockerfile` uses `python:3.12-slim` and pins uv 0.9.18. It runs `uv sync --frozen --no-dev` from `uv.lock`, copies the code and runs `collectstatic` (admin CSS for WhiteNoise). It then switches to the non-root user `appuser` (uid 1000).
2. **Migrate:** once per deploy. Docker host: the `migrate` service in `docker-compose.prod.yml`, before the app starts. Render free plan: `render.yaml` sets `dockerCommand: sh scripts/render-start.sh`, which migrates and then execs gunicorn, because Render runs `preDeployCommand` only on paid plans; a free service is a single instance, so nothing races. On a paid Render plan, switch back to `preDeployCommand: python manage.py migrate --noinput`. The image's default CMD never migrates.
3. **Start:** `gunicorn config.wsgi:application --bind 0.0.0.0:${PORT:-8000} --workers 3 --timeout 60`, with access and error logs on stdout and stderr.
4. **Platforms:** Render web service (`render.yaml`, Singapore, free plan) or any Docker host. See [deployment](../deployment.md).

Before deploying, CI runs the backend tests against Postgres 16, `check --deploy --fail-level WARNING` with production-like settings, a missing-migration check, and `pip-audit` on the locked dependencies ([testing](../testing.md#ci-githubworkflowsciyml)).

## Health check
`GET /api/health/` is public; no token is needed. It runs `SELECT 1` against the database.

| State | Response |
|---|---|
| healthy | `200 {"status": "healthy"}` |
| database unreachable | `503 {"status": "unhealthy"}`; the exception is logged |

It deliberately returns no version, settings or error detail. Render uses it as `healthCheckPath`, sending the service's `onrender.com` hostname as `Host` (settings add it to `ALLOWED_HOSTS`). The path is exempt from the HTTPS redirect (`SECURE_REDIRECT_EXEMPT`), because Render counts a 3xx as healthy and the redirect would skip the database check. `docker-compose.prod.yml` calls it from inside the container with a valid `Host` and `X-Forwarded-Proto: https`, so the HTTPS redirect doesn't fail the check. Use it for both liveness and readiness.

## Logging
- Everything goes to the console (stdout/stderr), for the platform's log collection to pick up. Format: `LEVEL timestamp logger message`.
- Root level comes from `LOG_LEVEL` (default `INFO`). `django.request` logs at `WARNING` and above: every 4xx and 5xx with its path, and full tracebacks for 5xx.
- gunicorn writes one access-log line per request.
- `accounts.authentication` logs key set lookup failures at `WARNING`. Rejected tokens are otherwise logged only as `django.request` 401 warnings.
- No request IDs, structured JSON logs or user IDs in log lines. Nothing logs tokens or request bodies.

## Monitoring
Nothing in the repository sets up metrics, tracing, error tracking (such as Sentry) or alerts. The only automated signal is the platform's health check. `TODO: confirm` whether production has monitoring configured outside the repository.

## Scaling notes
- **Stateless processes.** No sessions, uploads or local files are used by the API. The Clerk key cache is per worker and rebuilds itself. Instances can be added freely; migrations must stay a separate step.
- **Workers.** 3 synchronous gunicorn workers with a 60 s timeout. There are no async views.
- **Per-request cost.** List endpoints return everything; only the transaction list can be paged. Accounts, net worth and holdings load the user's whole ledger (`Valuer`, `RateBook`) on every request. The web app still loads the full transaction history once (for the dashboard, analytics, reconciliation and export). After each change it re-fetches only the lists the change affects. That suits personal-scale data but grows linearly with history ([known issues](../known-issues.md)).
- **Net worth** is capped at 400 points per request to bound CPU. The dates are generated lazily and stop at 401, so the cap holds before any work is done. Net worth and holdings are also rate-limited to 60 requests a minute per user ([security](security.md#rate-limiting)).
- **Concurrency.** Balance updates lock the affected account rows (`SELECT … FOR UPDATE`) inside a transaction, so concurrent writes to one account serialise rather than lose updates. The oversell check on sells locks the investment account, and a closed reconciliation is checked under the account lock.
- **Free tier.** The Render free plan sleeps after 15 idle minutes; the first request afterwards takes about 50 s.
