# Accounts and valuations

Endpoints for a user's accounts (`/api/accounts/`) and the hand-typed values of manually valued accounts (`/api/valuations/`).
All need a Bearer token and only see the caller's data. Examples use `API=http://127.0.0.1:8000/api` and a token in `$TOKEN` ([authentication](../authentication.md#getting-a-token)).

## Fields
| Field | Type | In | Rules |
|---|---|---|---|
| `id` | UUID | response | — |
| `userid` | string | response | the owner's internal user ID (`TODO: confirm` it's needed) |
| `name` | string | request, response | **required**; ≤ 100 chars |
| `account_type` | enum | request, response | `cash` (default), `checking`, `savings`, `credit`, `ewallet`, `loan`, `investment`, `property`, `vehicle`, `other_asset` |
| `currency` | string | request, response | ISO 4217, case-insensitive (`usd` → `USD`); default `PHP` |
| `initial_balance` | decimal string | **request only, create only** | default `0`; ≤ 14 digits, 2 places. Ignored on update |
| `opened_on` | date | request, response | default today (UTC) |
| `color` | string | request, response | ≤ 50; default `green` |
| `icon` | string | request, response | ≤ 50; default `account_balance` |
| `balance` | decimal string | response | ledger balance; `0.00` for manual and market accounts. Never writable |
| `opening_balance` | decimal string | response | balance on `opened_on` |
| `classification` | `asset` \| `liability` | response | from `account_type` ([data models](../data-models.md#account-accountsaccount)) |
| `valuation_mode` | `ledger` \| `manual` \| `market` | response | from `account_type` |
| `current_value` | decimal string \| null | response | today's value in the account's currency: `balance`, the latest valuation, or holdings at market |
| `current_value_base` | decimal string \| null | response | the same in PHP; **`null` when an FX rate is missing** |
| `created_at`, `updated_at` | timestamp | response | — |

Credit cards and loans are liabilities: send and receive their balance as a **negative** amount owed (`-4200.00`).

## List accounts
`GET /api/accounts/` returns all the caller's accounts, sorted by `name`. It has no filters.

```sh
curl -s "$API/accounts/" -H "Authorization: Bearer $TOKEN"
```

`200 OK`:
```json
[
  {
    "id": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10",
    "userid": "1",
    "name": "Everyday Savings",
    "balance": "25000.00",
    "opening_balance": "25000.00",
    "opened_on": "2026-01-01",
    "currency": "PHP",
    "account_type": "savings",
    "classification": "asset",
    "valuation_mode": "ledger",
    "current_value": "25000.00",
    "current_value_base": "25000.00",
    "color": "green",
    "icon": "savings",
    "created_at": "2026-12-03T06:15:42.318056Z",
    "updated_at": "2026-12-03T06:15:42.318056Z"
  },
  {
    "id": "8b7a6c5d-4e3f-4a2b-9c1d-0e9f8a7b6c55",
    "userid": "1",
    "name": "Euro Account",
    "balance": "1000.00",
    "opening_balance": "1000.00",
    "opened_on": "2026-11-15",
    "currency": "EUR",
    "account_type": "savings",
    "classification": "asset",
    "valuation_mode": "ledger",
    "current_value": "1000.00",
    "current_value_base": null,
    "color": "green",
    "icon": "account_balance",
    "created_at": "2026-12-03T06:20:11.004512Z",
    "updated_at": "2026-12-03T06:20:11.004512Z"
  }
]
```
`current_value_base` is `null` here because the user has no EUR rate.

## Create an account
`POST /api/accounts/`

| Body field | Required | Notes |
|---|---|---|
| `name` | yes | |
| `account_type` | no | default `cash` |
| `currency` | no | default `PHP` |
| `initial_balance` | no | **ledger**: becomes `balance` and `opening_balance`. **manual**: becomes the first valuation, dated `opened_on`. **market** (`investment`): must be omitted or `0` |
| `opened_on`, `color`, `icon` | no | |

```sh
curl -s -X POST "$API/accounts/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name": "Everyday Savings", "account_type": "savings", "currency": "PHP",
       "initial_balance": "25000.00", "opened_on": "2026-01-01", "color": "green", "icon": "savings"}'
```

`201 Created` returns the account (same shape as the list items). A manual account created with `"initial_balance": "3500000.00"` comes back with `"balance": "0.00"` and `"current_value": "3500000.00"`.

`initial_balance` allows 14 digits, but a ledger account's `balance` holds 12. `TODO: confirm` what PostgreSQL returns above 9,999,999,999.99 (probably a `500`).

| Status | Body | Cause |
|---|---|---|
| 400 | `{"name": ["This field is required."]}` | missing name |
| 400 | `{"account_type": ["\"crypto\" is not a valid choice."]}` | unknown type |
| 400 | `{"currency": ["Currency must be a three-letter ISO 4217 code, e.g. PHP or USD."]}` | bad currency |
| 400 | `{"initial_balance": ["Investment accounts start empty; record buys to add holdings."]}` | balance on an `investment` account |

Send `request_id` (a UUID made once per new account) to make the create safe to retry: a repeat with the same id creates one account and returns the first response with `Idempotent-Replayed: true`.

## Get, update, delete an account
| Request | Success | Notes |
|---|---|---|
| `GET /api/accounts/{id}/` | `200` with the account | |
| `PATCH /api/accounts/{id}/` | `200` with the account | change `name`, `account_type`, `currency`, `opened_on`, `color`, `icon` |
| `PUT /api/accounts/{id}/` | `200` | full update; `name` required |
| `DELETE /api/accounts/{id}/` | `204` | deletes the account and its transactions, valuations, reconciliation sessions, trades, funds and fund history |

An account with a balance (or opening balance) or any activity can't switch between an asset type and a liability type (for example `checking` → `credit`): `400 {"account_type": ["An account with a balance or activity cannot switch from an asset to a liability. Create a new account instead."]}`. Switching within one kind (`checking` → `savings`, `credit` → `loan`) is allowed.

Deleting an account that has funds also deletes its funds and its fund ledger. Transfers with other accounts keep their other side on those accounts, with `" (<name>, account deleted)"` added to the description; those rows stay transfers and can be deleted on their own ([transactions](transactions.md#transfers)).

```sh
curl -s -X PATCH "$API/accounts/3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10/" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"color": "blue"}'
```

Update rules:
- `balance`, `opening_balance` and `initial_balance` are ignored on update. To change a ledger balance, record a transaction or close a [reconciliation](reconciliations.md).
- `currency` can't change once the account has transactions, valuations or trades.
- `account_type` can't change to a type with a different `valuation_mode` once the account has activity. Changing `savings` to `checking` is fine.
- Changing `opened_on` doesn't recompute `opening_balance` or `balance`. It only moves where the opening balance starts counting in [net worth](net-worth.md).

| Status | Body | Cause |
|---|---|---|
| 400 | `{"currency": ["Currency cannot change once the account has transactions, valuations or trades: every recorded amount is in the current currency."]}` | |
| 400 | `{"account_type": ["An account with activity cannot switch from manual to ledger valuation. Create a new account instead."]}` | |
| 404 | `{"detail": "No Account matches the given query."}` | unknown ID, or another user's |

Deleting a transfer's account deletes only that account's rows; the other side stays on the other account and can be removed with [`DELETE /api/transfers/{group}/`](transactions.md#delete-a-transfer). Deleting an **investment** account deletes its trades but **keeps their cash legs** on the cash accounts that paid or received the money, because that money really moved: those balances don't change. Each leg's description is rewritten to say what it was (`Buy 10 VT at 100 in Broker (account deleted)`). Buy and sell legs stay trade legs (not income or spending) and can now be deleted on their own; dividend legs stay income.

## Valuations
The value of a `manual` account (`property`, `vehicle`, `other_asset`) on a date. Its value on any date is the latest valuation on or before that date.

| Field | Type | Rules |
|---|---|---|
| `id` | UUID | response |
| `account` | UUID | **required**; the caller's `manual` account |
| `date` | date | **required**; one valuation per account per date |
| `value` | decimal string | **required**; ≤ 14 digits, 2 places, in the account's currency. The sign isn't checked (`TODO: confirm` negatives are intended) |
| `note` | string | ≤ 200; default empty |
| `created_at` | timestamp | response |

| Request | Success | Notes |
|---|---|---|
| `GET /api/valuations/?account={id}` | `200`, newest `date` first | `account` filter optional |
| `POST /api/valuations/` | `201` | |
| `GET`, `PUT`, `PATCH`, `DELETE /api/valuations/{id}/` | `200` / `200` / `200` / `204` | |

```sh
curl -s -X POST "$API/valuations/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"account": "5e4d3c2b-1a09-4f8e-9d7c-6b5a4f3e2d43", "date": "2026-11-30", "value": "3650000.00", "note": "Agent estimate"}'
```

`201 Created`:
```json
{
  "id": "8c9d0e1f-2a3b-4c4d-9e5f-6a7b8c9d0e87",
  "account": "5e4d3c2b-1a09-4f8e-9d7c-6b5a4f3e2d43",
  "date": "2026-11-30",
  "value": "3650000.00",
  "note": "Agent estimate",
  "created_at": "2026-12-03T06:16:02.680854Z"
}
```

| Status | Body | Cause |
|---|---|---|
| 400 | `{"date": ["Condo Unit already has a value for 2026-11-30."]}` | duplicate date |
| 400 | `{"account": ["Everyday Savings is valued from its ledger, not by hand."]}` | not a manual account |
| 400 | `{"account": ["Invalid pk \"…\" - object does not exist."]}` | unknown account, or another user's |
| 404 | `{"detail": "No ValuationEntry matches the given query."}` | unknown or foreign valuation ID |
| 400 | `{"account": ["'abc' is not a valid ID."]}` | malformed `?account=` value |
