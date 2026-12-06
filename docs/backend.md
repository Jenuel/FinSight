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
- An edit or delete locks the row's account(s), then the row itself (`_lock_stored_row`), and works from that stored row, never from the caller's in-memory copy. So a stale copy (another tab, a retried request) can't reverse an amount twice or reverse the wrong one. Deleting a row that is already gone deletes nothing and returns `(0, {})`; the API answers `404`. `InvestmentTransaction.delete()` locks the trade row the same way before it deletes the cash leg.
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
- Currency can't change, and an account can't switch valuation mode, once it has transactions, valuations or trades. It can't switch classification (asset ↔ liability) once it has activity or a non-zero balance or opening balance: that would flip the meaning of every amount.
- Responses include `current_value` (own currency) and `current_value_base` (PHP, `null` if an FX rate is missing).
- Deleting an account cascades to its transactions and valuations. An investment account's trades go with it, but their cash legs **stay** on the cash accounts (the money really moved, and a closed reconciliation may include it); `Account.delete()` only rewrites each leg's description, then the cascade removes the trades without calling `InvestmentTransaction.delete()`. The legs become orphaned trade legs: still not income or spending, deletable on their own.
- Transfers survive the same way: the other side of each transfer stays on its account, with "(<name>, account deleted)" added to its description (`Transaction.is_orphaned_transfer_leg`). It can be deleted on its own.
- The account's fund history goes with it: `FundAllocation.objects.purge_account_history()` removes its allocations in one raw delete (the rows PROTECT each other and their funds), then the cascade removes the funds. Append-only still holds for every account that exists.

## Transactions and transfers (`transactions/`)
- Transactions post only to ledger-mode accounts. The list endpoint filters by `account`, `transaction_type`, `category`, `start_date`, `end_date`, `entry_type`, `reconciliation_status`, `reconciliation_session`, `is_adjustment`, `is_backdated`, `transfer_group`, plus `cashflow` (income and spending only), `search` (description, category or amount) and opt-in `limit`/`offset` paging.
- `amount_base` is the PHP amount at the transaction date's rate, or `null`.
- A transfer (`transactions/services.py: create_transfer`) writes 2–3 rows in one atomic block, sharing `transfer_group`, with `transfer_role` `out`, `in` and optionally `fee`. Different currencies require `to_amount`; same currency requires equal amounts.
- `trade` marks the cash leg of an investment buy or sell. Rows with role `out`/`in`/`trade` are **not** income or spending; `fee` is spending.
- A single leg can't be edited or deleted through `/api/transactions/` (400). Delete the whole transfer via `/api/transfers/{group}/`, or the trade via `/api/investment-transactions/{id}/`. The exceptions are a `trade` leg whose trade no longer exists (`Transaction.is_orphaned_trade_leg`) and a transfer leg whose other account was deleted (`Transaction.is_orphaned_transfer_leg`): each can be deleted on its own, with `allow_unassigned_short` set, as for a whole transfer.
- No future dates: `Transaction.save()` refuses a new row, or a date change, after `latest_entry_date()` (server today + 1 day, for UTC+8 users) with `FutureDateError` → `400 code: "future_date"`. Trades and reconciliation periods use the same limit.
- Creates of transactions, transfers, trades, accounts, funds and fund moves go through `funds.idempotency.run_once`: a repeated `request_id` replays the stored response.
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
- `opening_balance` is never taken from the client. It is `ledger_balance_before(account, period_start)`: the balance less every row dated on or after the start. It is set on create and update, and read again on close.
- An account has at most one open session (REC-08), and a period may not share a day with a closed session of the same account (`closed_overlapping`). Create and update check both with the account row locked; close checks the overlap again.
- `POST /api/reconciliations/{id}/close/` with `actual_balance`, under a lock on the account and then the session, so a double submit can't book two adjustments and the ledger holds still while it is read:
  - keeps the session's `period_end` (or sets it to today when none was given), computes `expected_balance` (opening + every transaction in the period, back-dated rows and adjustments included: the ledger balance at `period_end`) and `variance`
  - books the adjustment while the session is still open (a closed period refuses new rows), with `allow_unassigned_short` set
  - if variance ≠ 0, adds an `is_adjustment` transaction dated `period_end` (category `Reconciliation Adjustment`, linked through `reconciliation_session`)
  - marks the period's `pending` transactions `cleared`
- A closed session is read-only: closing, editing or deleting it returns 400. An open session can be edited or deleted (discarded).
- A closed session's period is locked. `Transaction.save()`/`delete()` call `refuse_in_closed_period()` under the account lock for a new row, a deleted row, and an edit that changes amount, type, account or date (old and new day both checked); it raises `ClosedPeriodError`, which `config/exception_handler.py` turns into `400 {detail, code: "period_reconciled", ...}`. Words (description, category) can still change.
- `POST /api/reconciliations/{id}/reopen/` (`ReconciliationSession.reopen()`) undoes a close: account then session locked, only the account's latest closed session and only with no session open; sets it open first, then deletes its adjustment and sets the period's cleared rows back to pending.

## Funds and recorded facts
- Fund rules refuse an ordinary spend that would take a pocket below zero (`funds.services.sync_transaction`). A write that records something that already happened sets `Transaction.allow_unassigned_short` and is never refused for funds: reconciliation adjustments (close and reopen), trade cash legs (create and delete) and transfer deletes. Unassigned may go below zero then; a fund asked to give back more than it holds gives what it has and Unassigned covers the rest, so funds themselves stay at zero or above.
- A short Unassigned is a state the person fixes on the Funds page (`overview` returns `balanced: false` and `out_of_balance_by`), not a fault: `verify_balances` doesn't report it. Once short, ordinary spends can't make it worse; moves back repair it.

## Endpoints
The full API reference (every endpoint, its fields, examples and errors) is in [api](api/README.md#endpoint-index). In short: everything is under `/api/`, needs a Bearer token except `health/`, returns plain arrays of up to 1,000 rows (every list pages when asked with `limit`), and `investment-transactions/` has no update.
