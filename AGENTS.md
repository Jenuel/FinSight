# FinSight: agent guide

Entry point for coding agents. Read this first, then open only the topic doc you need from the table at the bottom.

## Project
FinSight is a personal-finance tracker: accounts, income and expense transactions, transfers, multi-currency with hand-typed FX rates, net worth history, investment holdings, analytics, natural-language "quick log" entry and statement reconciliation. It is a monorepo:

- `backend/`: Django 6 + Django REST Framework API (Python 3.12, `uv`). Postgres in production, SQLite locally.
- `client/`: Next.js 16 (App Router) + React 19 + TypeScript single-page app. It runs against the API or fully offline on demo data.
- Auth is Clerk: the client sends a Clerk JWT, the backend verifies it. Base currency is PHP.

## Commands
Backend commands run from `backend/`, client commands from `client/`.

| Task | Command |
|---|---|
| Backend install | `uv sync --frozen` |
| Backend tests (no Postgres needed) | `SECRET_KEY=x DEBUG=True uv run python manage.py test --settings=config.settings_test` |
| Migration check | `SECRET_KEY=x DEBUG=True uv run python manage.py makemigrations --check --dry-run --settings=config.settings_test` |
| Backend dev server | `uv run python manage.py runserver` (needs `backend/.env`; see [local-dev](docs/local-dev.md) before running it) |
| Client install | `npm ci` |
| Client typecheck | `npx tsc --noEmit` |
| Client lint | `npx eslint .` |
| Client dev server | `npx next dev -p 3001 --webpack` |
| Client build | `npx next build --webpack` |

There is no client test suite. CI runs the backend tests against Postgres, plus `check --deploy` and dependency audits; see [testing](docs/testing.md).

## Rules that matter most
- **The ledger is guarded.** `Account.balance` changes only through `Transaction.save()`/`delete()`. Never write balances directly or bulk-edit transactions. See [backend](docs/backend.md).
- **Money is exact.** In the client, parse API decimals with `parseMoney`, add with `sumMoney`, format with `formatMoney(amount, currency)`, send with `toApiMoney`/`toApiDecimal` (all in `client/lib/money.ts`). Never `parseFloat` and add money. In the backend, money is `DecimalField(12, 2)`.
- **Never guess FX.** A missing rate gives `null` (`amountBase`, `currentValueBase`). Surface it; don't treat it as 0.
- **One API layer.** Only `client/lib/services/api-service.ts` talks HTTP and maps snake_case ↔ camelCase. Pages call `useFinance()` (`client/lib/context.tsx`), never services.
- **Security defaults are safe.** Settings default to production-safe values; dev mode is opted into through env vars. Don't add insecure defaults; CI's `check --deploy` enforces this.
- **Next.js 16 differs from older versions.** Read `client/node_modules/next/dist/docs/` before Next-specific code (`client/AGENTS.md`).
- **Comments explain "why".** Keep the detailed rationale comments, especially around security and the ledger.
- **Model change → migration.** CI fails on missing migrations.
- **Commits** use Conventional Commits (`feat:`, `fix:`, `refactor:`, `docs:`, `build:`, `ci:`, `chore:`, `test:`). The `commit` skill in `.claude/skills/commit/` has the full rules.

## Topic docs

| Doc | Read this when… |
|---|---|
| [architecture](docs/architecture.md) | you need the big picture: how a request flows and which directory owns what |
| [backend](docs/backend.md) | you change models, serializers or views; or need the ledger, transfer, FX, valuation or reconciliation rules; or the endpoint list |
| [api](docs/api/README.md) | you call or change an endpoint and need its exact fields, examples, errors, env vars, or the API's security and operations notes |
| [client](docs/client.md) | you change the client data layer, state, API mapping, error handling or money formatting |
| [auth](docs/auth.md) | you touch sign-in, Clerk, JWT verification, local/guest modes or 401 handling |
| [local-dev](docs/local-dev.md) | you set up or run the app locally, or hit env, port, CORS or Windows build problems |
| [testing](docs/testing.md) | you run or add tests, or need to know what CI checks |
| [deployment](docs/deployment.md) | you deploy (Render, Vercel, Docker) or change production env vars |
| [motion](docs/motion.md) | you change animations, transitions or the CSS component classes in `client/app/globals.css` |
| [requirements](docs/requirements.md) | you need to know what a feature must do, or check an open product decision |
| [known-issues](docs/known-issues.md) | before starting work: what is broken, missing or inconsistent right now |
