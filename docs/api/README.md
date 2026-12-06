# FinSight API

Developer documentation for the FinSight REST API (`backend/`): what it does, how to run it, how to authenticate, and every endpoint with examples.
Written for web-app developers and new backend engineers. Everything here was checked against the code and a running API; anything the code doesn't settle is marked `TODO: confirm` and collected under [Open questions](#open-questions).

## Contents
| Doc | Covers |
|---|---|
| This page | [Overview](#overview), [endpoint index](#endpoint-index), [conventions](#conventions), [versioning](#versioning-and-changelog-policy), [open questions](#open-questions) |
| [Getting started](getting-started.md) | prerequisites, setup, environment variables, migrations, running, tests |
| [Authentication](authentication.md) | Clerk JWTs, headers, token refresh, the ownership model |
| [Errors](errors.md) | error body shapes, status codes, common messages |
| [Data models](data-models.md) | every entity, its fields and constraints, the relationships |
| API reference | [accounts and valuations](reference/accounts.md), [transactions and transfers](reference/transactions.md), [FX rates](reference/fx-rates.md), [investments and holdings](reference/investments.md), [net worth](reference/net-worth.md), [reconciliations](reference/reconciliations.md) |
| [Operations](operations.md) | background jobs and integrations, deployment, health, logging, scaling |
| [Security](security.md) | validation, rate limiting, secrets, known risks |

## Overview
FinSight is a personal-finance ledger. The API stores one user's accounts and money movements and derives everything else from them:

- **Accounts** of ten types. Each is valued one of three ways: by its transactions (*ledger*: bank, wallet, cash, card, loan), by hand-typed valuations (*manual*: property, vehicle, other asset), or by its investment holdings (*market*).
- **Transactions** (income and expense) on ledger accounts. A stored balance per account is kept in step with them.
- **Transfers** between the user's own accounts, written as 2–3 linked transactions, including across currencies.
- **Multi-currency.** Every account and security has an ISO 4217 currency. Users type in FX rates against the base currency, **PHP**. A conversion with no rate returns `null`; the API never guesses a rate.
- **Investments**: securities, closing prices, and buy/sell/dividend trades with an optional cash side. Holdings and gains are computed from the trades, never stored.
- **Net worth** history at day, week or month ends.
- **Statement reconciliation**: compare the ledger with a bank statement and book an adjustment for any difference.

### Architecture
| Piece | Detail |
|---|---|
| Framework | Django 6 + Django REST Framework 3.17 on Python 3.12, dependencies managed with `uv` |
| Apps | `accounts` (accounts, valuations, auth), `transactions` (ledger, transfers), `fx` (rates, conversion), `investments`, `networth`, `reconciliation`; routes in `backend/config/urls.py` |
| Database | PostgreSQL in production (Supabase); SQLite locally and in tests |
| Auth | Clerk-issued RS256 JWTs, verified against Clerk's JWKS; no sessions or API keys for the API |
| Serving | gunicorn in a Docker image (`backend/Dockerfile`), on Render; WhiteNoise serves the Django admin's static files |
| Queues, caches, workers | none; the only in-process cache is Clerk's signing keys (1 hour) |

The design rules behind the ledger (why balances can only change through `Transaction.save()`/`delete()`, how transfers are linked) are in [backend](../backend.md).

## Endpoint index
Base path `/api/`. Every endpoint needs `Authorization: Bearer <token>` except `health/`.

| Method | Path | Purpose | Reference |
|---|---|---|---|
| GET | `/api/health/` | liveness and database check (public) | [operations](operations.md#health-check) |
| GET, POST | `/api/accounts/` | list, create accounts | [accounts](reference/accounts.md) |
| GET, PUT, PATCH, DELETE | `/api/accounts/{id}/` | read, update, delete an account | [accounts](reference/accounts.md) |
| GET, POST | `/api/valuations/` | list, add values for manual accounts | [accounts](reference/accounts.md#valuations) |
| GET, PUT, PATCH, DELETE | `/api/valuations/{id}/` | one valuation | [accounts](reference/accounts.md#valuations) |
| GET, POST | `/api/transactions/` | list (filterable), create income/expense | [transactions](reference/transactions.md) |
| GET, PUT, PATCH, DELETE | `/api/transactions/{id}/` | one transaction | [transactions](reference/transactions.md) |
| POST | `/api/transfers/` | move money between own accounts | [transactions](reference/transactions.md#transfers) |
| DELETE | `/api/transfers/{transfer_group}/` | delete every row of a transfer | [transactions](reference/transactions.md#delete-a-transfer) |
| GET, POST | `/api/fx-rates/` | list, add FX rates | [FX rates](reference/fx-rates.md) |
| GET, PUT, PATCH, DELETE | `/api/fx-rates/{id}/` | one rate | [FX rates](reference/fx-rates.md) |
| GET, POST | `/api/securities/` | list, add securities | [investments](reference/investments.md#securities) |
| GET, PUT, PATCH, DELETE | `/api/securities/{id}/` | one security | [investments](reference/investments.md#securities) |
| GET, POST | `/api/prices/` | list, add closing prices | [investments](reference/investments.md#prices) |
| GET, PUT, PATCH, DELETE | `/api/prices/{id}/` | one price | [investments](reference/investments.md#prices) |
| GET, POST | `/api/investment-transactions/` | list, record trades | [investments](reference/investments.md#investment-transactions) |
| GET, DELETE | `/api/investment-transactions/{id}/` | read, delete a trade (no updates) | [investments](reference/investments.md#investment-transactions) |
| GET | `/api/holdings/` | positions computed from trades | [investments](reference/investments.md#holdings) |
| GET | `/api/net-worth/` | net worth series and account values | [net worth](reference/net-worth.md) |
| GET, POST | `/api/reconciliations/` | list, open sessions | [reconciliations](reference/reconciliations.md) |
| GET, PUT, PATCH, DELETE | `/api/reconciliations/{id}/` | one session | [reconciliations](reference/reconciliations.md) |
| POST | `/api/reconciliations/{id}/close/` | close with the statement balance | [reconciliations](reference/reconciliations.md#close-a-session) |
| — | `/admin/` | Django admin (staff login, not part of the API; served only when `ADMIN_ENABLED` is on) | [security](security.md#django-admin) |

`HEAD` works wherever `GET` does. `OPTIONS` works on every route and returns DRF's metadata, including field definitions for routes that accept a `POST`.

## Conventions
- **Trailing slash required.** A `GET` without it gets a `301` to the slashed URL. A `POST`, `PUT`, `PATCH` or `DELETE` without it fails: `500` when `DEBUG=True`, and in production a `301` that clients follow as a `GET`, so the body is lost.
- **JSON in and out.** Field names are `snake_case`. DRF also accepts form and multipart bodies, but the web app only sends JSON. A browser `GET` with `Accept: text/html` gets DRF's browsable HTML page.
- **IDs** are UUID strings. The exception is `userid` on accounts, the internal integer user ID as a string (`"1"`).
- **Money and other decimals** are returned as **strings** (`"1250.00"`) so no precision is lost. Requests accept strings or numbers; send strings. Decimal limits, which return a `400` when exceeded: money 2 places, FX rates 8, quantities 8, unit and closing prices 6.
- **Dates** are `YYYY-MM-DD`. **Timestamps** (`created_at`, `updated_at`, `closed_at`) are ISO 8601 in UTC with microseconds, for example `2026-12-03T06:15:42.318056Z`.
- **"Today" is the UTC date** (`TIME_ZONE = 'UTC'`). Defaults that use it: `opened_on`, `transaction_date`, a trade's `date`, the date a reconciliation closes on, and the default `date` and `to` of holdings and net worth. In Manila (UTC+8), the server's "today" changes at 08:00 local time. `TODO: confirm` whether this is intended.
- **Paging.** Without `limit`, a list returns a plain JSON array of the user's rows, up to 1,000 (holdings and net worth return an object). A longer list is refused with `400` and `"code": "page_required"`: page through it instead. Every list takes `limit` (up to 200) and `offset` and then returns `{count, next, previous, results}`; pages are ordered with the row ID as the last tie-breaker, so they don't overlap. `GET /api/transactions/` pages also carry totals, and that list takes a `search` parameter ([transactions](reference/transactions.md#paging)). Each list has a fixed sort order, given in the reference. There is no sorting parameter.
- **Filters** are exact-match query parameters, listed per endpoint. Unknown parameters are ignored. A malformed UUID or date in a filter is a `400` naming the parameter.
- **Updates.** `PATCH` changes only the fields you send. `PUT` needs every required field. Read-only fields sent in a body are ignored, not rejected.
- **Idempotency.** Creates of transactions, transfers, trades, accounts, funds and fund moves accept `request_id` (a UUID). A repeat with the same id records nothing and returns the first response with `Idempotent-Replayed: true`; the web app sends one id per entry and keeps it when the person retries. Without `request_id`, `POST` is not idempotent. A second `DELETE` of the same object returns `404`.
- **CORS.** Only the origins in `CORS_ALLOWED_ORIGINS` may call the API from a browser. There are no cookies (`CORS_ALLOW_CREDENTIALS` is off); the `Authorization` header is allowed. See [getting started](getting-started.md#environment-variables).
- **Versioning.** None: no version in the path or headers. See below.

## Versioning and changelog policy
The API is unversioned, and its only consumer is the web app in `client/` in the same repository. An API change and the client code that uses it ship together, in one pull request.

- Commits follow Conventional Commits (`.claude/skills/commit/SKILL.md`). A breaking API change is marked with `!` after the type (for example `feat(api)!: …`) and a `BREAKING CHANGE:` footer that says what clients must do.
- There is no CHANGELOG file and no deprecation period. `TODO: confirm` a policy (path versioning such as `/api/v2/`, a deprecation window, a changelog) before any third party integrates.

## Open questions
Every `TODO: confirm` in these docs, for the team to settle:

1. **Server "today" is UTC.** Should defaults and the reconciliation close date use `Asia/Manila`? ([Conventions](#conventions))
2. **Versioning.** Is a versioning and deprecation policy needed for outside consumers? ([above](#versioning-and-changelog-policy))
3. **Rate limits.** Throttling is on with default rates (60/min anonymous, 600/min per user, 60/min for reports). Are those right for real use? ([security](security.md#rate-limiting))
4. **`initial_balance` size.** It accepts 14 digits, but a ledger account's balance column holds 12. What happens on PostgreSQL when the value is over 9,999,999,999.99 (probably a `500`)? ([accounts](reference/accounts.md#create-an-account))
5. **Negative valuations** are accepted. Are they intended, for example for an asset worth less than its loan? ([accounts](reference/accounts.md#valuations))
6. **Exchange matching.** A security's `exchange` is case-sensitive in the duplicate check (`NYSEARCA` and `nysearca` are different). Intended? ([investments](reference/investments.md#securities))
7. **Back-dated sells.** Decided: a sell is checked against the whole timeline, so a back-dated sell that leaves a later sell short is refused. ([investments](reference/investments.md#record-a-trade))
8. **`userid`.** Accounts expose the internal user ID. Does any consumer need it? ([accounts](reference/accounts.md#fields))
9. **Operations.** Is `verify_balances` scheduled anywhere, and is there monitoring or alerting beyond Render's health check? Neither is in the repository. ([operations](operations.md))
10. **Django admin in production.** Decided: production doesn't serve `/admin/` unless `ADMIN_ENABLED=True`, and failed logins lock a username. ([security](security.md#django-admin))
11. **Email claim.** Clerk's default session token has no `email` claim, so stored user emails stay empty unless the Clerk instance adds one. Does production's? ([authentication](authentication.md#how-a-token-is-verified))
