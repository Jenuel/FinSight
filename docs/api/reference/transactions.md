# Transactions and transfers

Endpoints for income and expense entries (`/api/transactions/`) and for transfers between the caller's own accounts (`/api/transfers/`).
Every change moves the account's stored `balance` in the same database transaction. Examples use `$API` and `$TOKEN` as in [accounts](accounts.md).

## Fields
| Field | Type | In | Rules |
|---|---|---|---|
| `id` | UUID | response | — |
| `account` | UUID | request, response | **required**; the caller's account, and it must be a `ledger` account (not property, vehicle, other asset or investment) |
| `account_details` | object | response | `{id, name, currency}` of the account |
| `transaction_type` | `income` \| `expense` | request, response | **required** |
| `amount` | decimal string | request, response | **required**; 0.01 to 9,999,999,999.99, 2 places; always positive |
| `category` | string | request, response | ≤ 100; default `Uncategorized`; free text (categories are not a server resource) |
| `description` | string \| null | request, response | optional |
| `transaction_date` | date | request, response | default today (UTC); not after tomorrow (see [Dates](#dates)) |
| `entry_type` | `exact` \| `estimated` \| `manual` | request, response | default `exact` |
| `reconciliation_status` | `pending` \| `cleared` \| `adjusted` | response | `pending` on new rows; a reconciliation close sets `cleared` (or `adjusted` on its adjustment) |
| `reconciliation_session` | UUID \| null | response | set on adjustments a close created |
| `is_adjustment` | bool | response | `true` only on adjustments a close created |
| `is_backdated` | bool | request, response | default `false`; a label the client sets (logged late). A reconciliation counts the row like any other |
| `transfer_group` | UUID \| null | response | shared by every row of one transfer |
| `transfer_role` | `out` \| `in` \| `fee` \| `trade` \| null | response | set only by transfers and trades |
| `amount_base` | decimal string \| null | response | `amount` in PHP at the rate on or before `transaction_date`; **`null` when no rate exists** |
| `created_at`, `updated_at` | timestamp | response | — |

`reconciliation_status`, `reconciliation_session` and `is_adjustment` are written only by a [reconciliation close](reconciliations.md); values sent for them are ignored. `entry_type` and `is_backdated` are the client's to set.

When totalling income and spending, leave out rows whose `transfer_role` is `out`, `in` or `trade`: they move money between accounts. `fee` rows are real spending.

## List transactions
`GET /api/transactions/` returns all matching rows, newest `transaction_date` first (then newest `created_at`, then `id`). Without `limit` it returns a plain array of every match, up to 1,000 rows (more is refused with `page_required`); with `limit` it returns one page (see [Paging](#paging)).

| Query param | Matches |
|---|---|
| `account` | account UUID |
| `transaction_type` | `income` or `expense` |
| `category` | category, **case-insensitive** exact match |
| `start_date`, `end_date` | `transaction_date` on or after / on or before (`YYYY-MM-DD`) |
| `entry_type` | `exact`, `estimated`, `manual` |
| `reconciliation_status` | `pending`, `cleared`, `adjusted` |
| `reconciliation_session` | session UUID |
| `is_adjustment`, `is_backdated` | `true`/`1`/`t` (any case); anything else means false |
| `transfer_group` | transfer UUID: the rows of one transfer |
| `cashflow` | `true`/`1`/`t`: income and spending only. Leaves out `out`, `in` and `trade` rows and adjustments; keeps `fee` rows |
| `search` | case-insensitive text in `description` or `category`, or in the amount (commas ignored, so `1,250` finds `1250.00`) |
| `limit`, `offset` | page size (at most 200) and the number of rows to skip. See [Paging](#paging) |

A malformed UUID or date returns `400` naming the parameter, e.g. `{"start_date": ["Use YYYY-MM-DD."]}`.

```sh
curl -s "$API/transactions/?account=3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10&transaction_type=expense&start_date=2026-11-01&end_date=2026-11-30" \
  -H "Authorization: Bearer $TOKEN"
```

`200 OK`:
```json
[
  {
    "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e65",
    "account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10",
    "account_details": { "id": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "name": "Everyday Savings", "currency": "PHP" },
    "transaction_type": "expense",
    "amount": "450.00",
    "category": "Food",
    "description": "Lunch with team",
    "transaction_date": "2026-11-28",
    "entry_type": "exact",
    "reconciliation_status": "pending",
    "reconciliation_session": null,
    "is_adjustment": false,
    "is_backdated": false,
    "transfer_group": null,
    "transfer_role": null,
    "amount_base": "450.00",
    "created_at": "2026-12-03T06:15:42.425081Z",
    "updated_at": "2026-12-03T06:15:42.425081Z"
  }
]
```

### Paging
Send `limit` (and `offset`, default 0) to get one page instead of the whole list. A `limit` above 200 is cut to 200. A `limit` that isn't a positive whole number is ignored, and the plain array comes back. The page carries `totals` (leave them out with `totals=false`, e.g. when loading the whole history page by page) for **every** row matching the filters, not only the rows on the page. The totals cover income and spending in the base currency (PHP) at each row's date. Like `cashflow`, they leave out transfer and trade legs and adjustments. A row whose currency has no FX rate on or before its date is not converted. It is counted in `missing_rates` instead of being treated as 0.

```sh
curl -s "$API/transactions/?limit=10&offset=0&transaction_type=expense&cashflow=true&search=lunch"   -H "Authorization: Bearer $TOKEN"
```

`200 OK`:
```json
{
  "count": 23,
  "next": "https://finsight-api.onrender.com/api/transactions/?cashflow=true&limit=10&offset=10&search=lunch&transaction_type=expense",
  "previous": null,
  "results": [ { "id": "c1d2e3f4-a5b6-4c7d-8e9f-0a1b2c3d4e65", "...": "same fields as above" } ],
  "totals": { "income": "0.00", "expense": "8450.00", "net": "-8450.00", "missing_rates": 0 }
}
```

## Create a transaction
`POST /api/transactions/`

```sh
curl -s -X POST "$API/transactions/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "transaction_type": "expense", "amount": "450.00",
       "category": "Food", "description": "Lunch with team", "transaction_date": "2026-11-28"}'
```

`201 Created` returns the transaction as above. The account's `balance` drops by 450.00 in the same database transaction.

| Status | Body | Cause |
|---|---|---|
| 400 | `{"amount": ["Ensure this value is greater than or equal to 0.01."]}` | zero or negative amount |
| 400 | `{"amount": ["Ensure that there are no more than 2 decimal places."]}` | e.g. `1.234` |
| 400 | `{"transaction_type": ["\"refund\" is not a valid choice."]}` | |
| 400 | `{"account": ["Condo Unit is not a cash account; it is valued manual, not by transactions."]}` | manual or investment account |
| 400 | `{"account": ["Invalid pk \"…\" - object does not exist."]}` | unknown account, or another user's |
| 400 | `{"detail": "2026-12-20 is in the future. Record an entry on or after the day it happens.", "code": "future_date", "date": "2026-12-20"}` | `transaction_date` after tomorrow (server day, UTC); see [Dates](#dates) |

Send `request_id` (a UUID the client makes once per entry) to make a create safe to retry: a repeat with the same id records nothing and returns the first response with the header `Idempotent-Replayed: true`. Transfers, trades, accounts, funds and fund moves take it too. A request that failed (4xx) frees its id.

### Dates
An entry is recorded on or after the day it happens: a `transaction_date` later than **tomorrow** on the server's (UTC) calendar returns `400` with `code: "future_date"`. The extra day keeps "today" allowed for a person whose day (Asia/Manila) is ahead of UTC. A future row moved the balance at once while net worth "today" left it out, so the two disagreed. Moving an existing row's date into the future is refused the same way; a row already dated in the future (from before this rule) can still be edited without changing its date. Transfers, trades and reconciliation periods follow the same rule.

## Get, update, delete a transaction
| Request | Success | Notes |
|---|---|---|
| `GET /api/transactions/{id}/` | `200` | |
| `PATCH /api/transactions/{id}/` | `200` | balances move to match; changing `account` moves the amount between the two accounts |
| `PUT /api/transactions/{id}/` | `200` | `account`, `transaction_type`, `amount` required |
| `DELETE /api/transactions/{id}/` | `204` | reverses the balance effect |

Changing the date to one after tomorrow returns `400` with `code: "future_date"` ([Dates](#dates)).

A row dated inside a **closed reconciliation** period of its account can't be created, deleted, or have its amount, type, account or date changed (moving a row into such a period counts too). Its description and category can still change. Transfers and trade cash legs follow the same rule. Reopen the reconciliation to change it:

| Status | Body |
|---|---|
| 400 | `{"detail": "Wallet is reconciled from 2026-11-01 to 2026-11-30. Reopen that reconciliation to change entries in it.", "code": "period_reconciled", "session": "…", "period_start": "2026-11-01", "period_end": "2026-11-30"}` |

A `DELETE` of a row that another request deleted first returns `404`.

Rows that belong to a transfer or trade (`transfer_role` set) can't be edited or deleted here:

| Status | Body | Cause |
|---|---|---|
| 400 | `{"non_field_errors": ["This row is part of a transfer or investment trade. Delete the transfer (or the investment transaction) and record it again instead of editing one side."]}` | `PUT`/`PATCH` on such a row |
| 400 | `{"detail": "This row is one side of a transfer or investment trade. Delete it through /api/transfers/ or /api/investment-transactions/ so every side goes together."}` | `DELETE` on such a row. A `trade` row whose trade no longer exists, or a transfer row whose other account was deleted, can be deleted (never refused for funds) |
| 404 | `{"detail": "No Transaction matches the given query."}` | unknown or foreign ID |

## Transfers
`POST /api/transfers/` moves money between two of the caller's `ledger` accounts. It writes these rows in one database transaction, all sharing a new `transfer_group`:

| Row | `transaction_type` | `category` | `transfer_role` | Account |
|---|---|---|---|---|
| sent | `expense` | `Transfer` | `out` | `from_account` |
| received | `income` | `Transfer` | `in` | `to_account` |
| fee (only if `fee` > 0) | `expense` | `Fees` | `fee` | `from_account` |

Paying a credit card is a transfer **to** the card account: its negative balance moves toward zero.

| Body field | Type | Required | Rules |
|---|---|---|---|
| `from_account` | UUID | yes | the caller's ledger account |
| `to_account` | UUID | yes | the caller's ledger account, different from `from_account` |
| `amount` | decimal string | yes | > 0, 2 places; in `from_account`'s currency |
| `to_amount` | decimal string \| null | **when currencies differ** | > 0; the amount received, in `to_account`'s currency. With the same currency it must equal `amount` |
| `fee` | decimal string \| null | no | ≥ 0; in `from_account`'s currency |
| `date` | date | yes | not after tomorrow ([Dates](#dates)) |
| `description` | string | no | default `"<from name> → <to name>"`; the fee row gets `"Fee: <description>"` |
| `request_id` | UUID | no | makes a retry safe: a repeat with the same id records once |

Between currencies, the two amounts are stored as given, so the rate actually received is kept on record. No FX rate is needed or used.

```sh
curl -s -X POST "$API/transfers/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"from_account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "to_account": "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c32",
       "amount": "2000.00", "fee": "15.00", "date": "2026-12-01", "description": "Card payment"}'
```

`201 Created` (rows shortened; each is a full transaction):
```json
{
  "transfer_group": "e7f8a9b0-c1d2-4e3f-8a4b-5c6d7e8f9076",
  "transactions": [
    { "id": "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c01", "account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10",
      "transaction_type": "expense", "amount": "2000.00", "category": "Transfer", "description": "Card payment",
      "transaction_date": "2026-12-01", "transfer_group": "e7f8a9b0-c1d2-4e3f-8a4b-5c6d7e8f9076", "transfer_role": "out", "amount_base": "2000.00" },
    { "id": "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c02", "account": "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c32",
      "transaction_type": "income", "amount": "2000.00", "category": "Transfer", "description": "Card payment",
      "transaction_date": "2026-12-01", "transfer_group": "e7f8a9b0-c1d2-4e3f-8a4b-5c6d7e8f9076", "transfer_role": "in", "amount_base": "2000.00" },
    { "id": "1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c03", "account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10",
      "transaction_type": "expense", "amount": "15.00", "category": "Fees", "description": "Fee: Card payment",
      "transaction_date": "2026-12-01", "transfer_group": "e7f8a9b0-c1d2-4e3f-8a4b-5c6d7e8f9076", "transfer_role": "fee", "amount_base": "15.00" }
  ]
}
```

| Status | Body | Cause |
|---|---|---|
| 400 | `{"from_account": ["This field is required."], "to_account": […], "amount": […], "date": […]}` | missing fields |
| 400 | `{"detail": "Choose two different accounts."}` | same account twice |
| 400 | `{"detail": "PHP to USD: enter the amount received in USD."}` | different currencies, no `to_amount` |
| 400 | `{"detail": "Both accounts use the same currency, so the amounts must match. Record any fee separately."}` | |
| 400 | `{"detail": "Amount must be greater than zero."}` / `"Amount received must be greater than zero."` / `"Fee cannot be negative."` | |
| 400 | `{"to_account": ["Condo Unit is not a cash account."]}` | manual or investment account |
| 400 | `{"detail": "… is in the future. …", "code": "future_date", "date": …}` | `date` after tomorrow |
| 400 | `{"from_account": ["Invalid pk \"…\" - object does not exist."]}` | unknown account, or another user's (same for `to_account`) |

There is no `GET /api/transfers/`. To read one transfer, use `GET /api/transactions/?transfer_group={group}`.

When one of the two accounts is deleted, the other account keeps its side of the transfer (the money really moved), with `" (<deleted account name>, account deleted)"` added to the description. It stays a transfer row (not income or spending). It can be deleted with `DELETE /api/transactions/{id}/` or with the transfer delete below.

## Delete a transfer
`DELETE /api/transfers/{transfer_group}/` deletes every row of the transfer, including the fee, and reverses each balance effect. It returns `204 No Content`. On an account with funds it is never refused for funds: a fund that has since spent the money gives back what it holds, and Unassigned covers the rest (it may go below zero).

```sh
curl -s -X DELETE "$API/transfers/e7f8a9b0-c1d2-4e3f-8a4b-5c6d7e8f9076/" -H "Authorization: Bearer $TOKEN"
```

It returns `404 {"detail": "Not found."}` when the group doesn't exist, isn't the caller's, isn't a UUID, or was already deleted. The cash legs of investment trades never match here; delete those through [investment transactions](investments.md#delete-a-trade).
