# Backend

The Django API's domain rules (ledger, accounts, transfers, FX, valuation, investments, reconciliation) and why they exist.
Read this before changing anything in `backend/`. The endpoint-by-endpoint contract is in [api](api/README.md); auth in [auth](auth.md); tests in [testing](testing.md).

## Conventions
- Each app: models, serializers, a DRF `ModelViewSet` (or function view), and its own `urls.py` with `DefaultRouter`, mounted under `api/` in `config/urls.py`.
- UUID primary keys. Money is `DecimalField(12, 2)` and is serialized as a decimal **string** (`"1234.56"`).
- Every viewset's `get_queryset()` filters by `request.user` (directly or through `account__user`). That is what makes detail routes owner-only. Serializers also check ownership on writes (`validate_account`, `OwnedAccountField`).
- Global `IsAuthenticated`: unauthenticated requests get **401** with `WWW-Authenticate: Bearer`.
- List endpoints return plain JSON arrays of up to 1,000 rows; a longer unpaged list is refused with code `page_required`. With `?limit=` (up to 200) and `?offset=` any list returns a page, ordered with the primary key as the last tie-breaker (`config/pagination.py`). `GET /api/transactions/?limit=` also adds base-currency totals for every matching row (`TransactionPagination` in `transactions/views.py`), unless `totals=false`.
- Business errors raise `ValidationError` (400) with a readable `detail` or field message. The client shows these as-is. Raise `ValidationError({'detail': '…'})` from views, not a bare string, which DRF renders as a list.
- List filters that take a UUID or date are parsed with `uuid_param` / `date_param` (`accounts/query_params.py`), so a malformed value is a 400 naming the parameter instead of a 500 from the queryset.
- Comments explain the "why" (security, ledger invariants). Keep that style.

## The ledger (`transactions/models.py`)
- `Account.balance = opening_balance + Σ signed transactions`. Only `Transaction.save()` and `delete()` change it, inside `transaction.atomic()` with `select_for_update()` on the account.
- `TransactionQuerySet` raises `LedgerBypassError` on bulk `delete()`, `bulk_create()`, and bulk `update()`/`bulk_update()` of amount, type or account. Admin bulk delete is removed. Save or delete rows one at a time.
- `AccountSerializer` makes `balance` read-only. `initial_balance` is accepted on create only and stored as `opening_balance` from `opened_on`; it is ignored on update.
- Drift check: `uv run python manage.py verify_balances [--fix] [--user NAME]` exits 1 when any balance disagrees with its transactions.

## Accounts (`accounts/`)
- `classification` (asset / liability) and `valuation_mode` (ledger / manual / market) are **derived from `account_type`**, never stored:
  - liabilities: `credit`, `loan` (balance negative = owed)
  - manual: `property`, `vehicle`, `other_asset`, valued from `ValuationEntry` rows (one per account per date)
  - market: `investment`, valued from holdings
  - ledger: `checking`, `savings`, `cash`, `ewallet`, `credit`, `loan`
- On create, a manual account's `initial_balance` becomes its first valuation; an investment account must start at 0.
- Currency can't change, and an account can't switch valuation mode, once it has transactions, valuations or trades.
- Responses include `current_value` (own currency) and `current_value_base` (PHP, `null` if an FX rate is missing).
- Deleting an account cascades to its transactions and valuations. `Account.delete()` first deletes an investment account's trades one at a time, so each trade's cash leg on its funding account is removed and its balance effect reversed (the cascade alone skips `InvestmentTransaction.delete()`). Admin bulk delete goes through it too.

## Transactions and transfers (`transactions/`)
- Transactions post only to ledger-mode accounts. The list endpoint filters by `account`, `transaction_type`, `category`, `start_date`, `end_date`, `entry_type`, `reconciliation_status`, `reconciliation_session`, `is_adjustment`, `is_backdated`, `transfer_group`, plus `cashflow` (income and spending only), `search` (description, category or amount) and opt-in `limit`/`offset` paging.
- `amount_base` is the PHP amount at the transaction date's rate, or `null`.
- A transfer (`transactions/services.py: create_transfer`) writes 2–3 rows in one atomic block, sharing `transfer_group`, with `transfer_role` `out`, `in` and optionally `fee`. Different currencies require `to_amount`; same currency requires equal amounts.
- `trade` marks the cash leg of an investment buy or sell. Rows with role `out`/`in`/`trade` are **not** income or spending; `fee` is spending.
- A single leg can't be edited or deleted through `/api/transactions/` (400). Delete the whole transfer via `/api/transfers/{group}/`, or the trade via `/api/investment-transactions/{id}/`. The one exception is a `trade` leg whose trade no longer exists (`Transaction.is_orphaned_trade_leg`, left by deletes before the fix above): it can be deleted on its own.
- `reconciliation_session`, `reconciliation_status` and `is_adjustment` are read-only in the API: only a reconciliation close writes them. `entry_type` and `is_backdated` stay client-writable.
- Server-written categories: `Transfer`, `Fees`, `Investments`, `Dividends`, `Reconciliation Adjustment`.

## FX (`fx/`)
- `FxRate`: per user, currency, date; `rate` = PHP per one unit (8 decimals). PHP itself can't have a rate; one rate per currency per date.
- `RateBook` loads a user's rates once per request. `convert()` uses the latest rate **on or before** the date and raises `MissingRateError` instead of guessing; `try_convert()` returns `None`.
- Base currency: `settings.BASE_CURRENCY = 'PHP'`.

## Investments (`investments/`)
- `Security` (per user, unique symbol + exchange; symbol upper-cased), `Price` (one close per security per date, 6 decimals), `InvestmentTransaction` (`buy` / `sell` / `dividend`; quantity 8 decimals, price 6).
- Trades are **create, list and delete only**. `record_investment_transaction()` validates (positive quantity, fees ≤ proceeds, cash account is a ledger account, enough units to sell) and books the cash leg on `cash_account`. Different currencies need `cash_amount`.
- Deleting a trade reverses its cash leg. A security with trades can't be deleted (`PROTECT`).
- Holdings (`GET /api/holdings/`) are derived, never stored: average cost from `positions_as_of()`, latest typed price, falling back to the last trade price (`price_source`).

## Net worth (`networth/`)
`Valuer` values every account on any date: ledger accounts from opening balance + transactions, manual from the latest valuation, investments from holdings. `GET /api/net-worth/` returns points per period end with assets, liabilities (positive amount owed), net worth, `complete: false` when a rate is missing, and `missing_rates`.

## Reconciliation (`reconciliation/`)
- `ReconciliationSession`: account, period, `opening_balance`, status `open`/`closed`. Only ledger accounts can be reconciled, and the period can't end before it starts.
- An account has at most one open session (REC-08): create and update check it with the account row locked.
- `POST /api/reconciliations/{id}/close/` with `actual_balance`, under a row lock on the session so a double submit can't book two adjustments:
  - keeps the session's `period_end` (or sets it to today when none was given), computes `expected_balance` (opening + the period's transactions, excluding adjustments and backdated rows) and `variance`
  - if variance ≠ 0, adds an `is_adjustment` transaction dated `period_end` (category `Reconciliation Adjustment`, linked through `reconciliation_session`)
  - marks the period's `pending` transactions `cleared`
- A closed session is read-only: closing, editing or deleting it returns 400. An open session can be edited or deleted (discarded).

## Endpoints
The full API reference (every endpoint, its fields, examples and errors) is in [api](api/README.md#endpoint-index). In short: everything is under `/api/`, needs a Bearer token except `health/`, returns plain arrays of up to 1,000 rows (every list pages when asked with `limit`), and `investment-transactions/` has no update.
