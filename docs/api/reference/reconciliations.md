# Reconciliations

Endpoints for checking an account against a statement (`/api/reconciliations/`). You open a session for a period and later close it with the statement balance; the API books an adjustment for any difference.
Examples use `$API` and `$TOKEN` as in [accounts](accounts.md).

## Lifecycle
1. **Open:** `POST /api/reconciliations/` with a ledger account, the period start and optionally the period end. The API sets `opening_balance` to the ledger balance at the end of the day before `period_start` (the account's balance less every row dated `period_start` or later, adjustments and back-dated rows included). After a closed session that ends the day before, this is that session's `actual_balance`. An account can have only one open session, and a period can't share a day with a closed session of the same account.
2. **Review:** list the period's pending rows with `GET /api/transactions/?account={id}&start_date={period_start}&end_date={period_end}&reconciliation_status=pending`.
3. **Close:** `POST /api/reconciliations/{id}/close/` with `actual_balance`, the statement balance. In one database transaction the API:
   - keeps the session's `period_end`, or sets it to **today (UTC)** when the session has none;
   - reads `opening_balance` from the ledger again, the same way as on open, so a row logged, edited or deleted since then for a day before the period is counted;
   - refuses the close if the period now shares a day with a closed session (possible only for a session made outside the API);
   - computes `expected_balance` = `opening_balance` + income − expense of **every** transaction on the account dated `period_start` through `period_end`: back-dated rows, earlier adjustments, transfer and trade rows included. That is the ledger balance at `period_end`, so after the close the ledger matches the statement;
   - sets `variance` = `actual_balance − expected_balance`, `status` = `closed` and `closed_at`;
   - if `variance` ≠ 0, creates an **adjustment** transaction on the account: `income` when positive and `expense` when negative, with `amount` = |variance|, category `Reconciliation Adjustment`, `is_adjustment: true`, `reconciliation_status: "adjusted"`, `entry_type: "estimated"`, and `reconciliation_session` = this session. It's dated `period_end` and moves the balance like any transaction. On an account with funds it is never refused for funds: it uses Unassigned, which may go below zero (the Funds page then asks the person to move money back);
   - marks the period's `pending`, non-adjustment rows `cleared`, including back-dated ones.

A closed session is read-only: it can't be closed again, edited or deleted. Its **period is locked** too: creating, deleting or changing the money of a transaction on that account dated inside the period (amount, type, account or date, moving a row in or out) returns `400` with `code: "period_reconciled"` (see [transactions](transactions.md#get-update-delete-a-transaction)). That covers the adjustment itself, transfers and trade cash legs. Changing only the description, category or other words is allowed. To change the period, [reopen](#reopen-a-session) the session.

## Fields
| Field | Type | In | Rules |
|---|---|---|---|
| `id` | UUID | response | — |
| `account` | UUID | request, response | **required**; the caller's ledger account, with no other open session |
| `account_details` | object | response | `{id, name, currency}` |
| `period_start` | date | request, response | **required** |
| `period_end` | date \| null | request, response | optional; not before `period_start`; set to today on close when empty |
| `opening_balance` | decimal string | response | computed from the ledger on open and again on close; a value sent in a request is ignored |
| `expected_balance`, `actual_balance`, `variance` | decimal string \| null | response | `null` until closed |
| `status` | `open` \| `closed` | response | — |
| `created_at`, `closed_at` | timestamp | response | `closed_at` is `null` until closed |

## List and open sessions
`GET /api/reconciliations/` returns sessions newest first. Optional filters: `account` (UUID) and `status` (`open` or `closed`).

```sh
curl -s -X POST "$API/reconciliations/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "period_start": "2026-11-01"}'
```

`201 Created`:
```json
{
  "id": "f0e1d2c3-b4a5-4968-8776-655443322ed0",
  "account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10",
  "account_details": { "id": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "name": "Everyday Savings", "currency": "PHP" },
  "period_start": "2026-11-01",
  "period_end": null,
  "opening_balance": "25000.00",
  "expected_balance": null,
  "actual_balance": null,
  "variance": null,
  "status": "open",
  "created_at": "2026-12-03T06:15:42.887024Z",
  "closed_at": null
}
```

| Status | Body | Cause |
|---|---|---|
| 400 | `{"account": ["Invalid pk \"…\" - object does not exist."]}` | unknown account, or another user's |
| 400 | `{"account": ["House is valued manual, not by transactions, so it has nothing to reconcile."]}` | a manual or investment account |
| 400 | `{"account": ["Wallet already has an open reconciliation. Close or discard it first."]}` | the account already has an open session |
| 400 | `{"period_end": ["The period has to end after it starts."]}` | |
| 400 | `{"period_end": ["A statement can't cover days that haven't happened yet."]}` | `period_start` or `period_end` after tomorrow (server day, UTC); the field named is the one in the future |
| 400 | `{"period_start": ["Wallet is already reconciled from 2026-10-01 to 2026-10-31. Start the new period after 2026-10-31."]}` | the period shares a day with a closed session; an open-ended period overlaps every closed session that ends on or after its start |
| 400 | `{"period_start": ["This field is required."]}` | missing fields |

## Close a session
`POST /api/reconciliations/{id}/close/`

| Body field | Type | Required |
|---|---|---|
| `actual_balance` | decimal string, 2 places | yes |

```sh
curl -s -X POST "$API/reconciliations/f0e1d2c3-b4a5-4968-8776-655443322ed0/close/" \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{"actual_balance": "67000.00"}'
```

`200 OK`:
```json
{
  "id": "f0e1d2c3-b4a5-4968-8776-655443322ed0",
  "account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10",
  "account_details": { "id": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "name": "Everyday Savings", "currency": "PHP" },
  "period_start": "2026-11-01",
  "period_end": "2026-12-03",
  "opening_balance": "25000.00",
  "expected_balance": "60205.00",
  "actual_balance": "67000.00",
  "variance": "6795.00",
  "status": "closed",
  "created_at": "2026-12-03T06:15:42.887024Z",
  "closed_at": "2026-12-03T06:21:03.901182Z"
}
```

The adjustment it created, from `GET /api/transactions/?reconciliation_session=f0e1d2c3-…` (shortened):
```json
{
  "id": "a9b8c7d6-e5f4-4a3b-9c2d-1e0f9a8b7c6d",
  "account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10",
  "transaction_type": "income",
  "amount": "6795.00",
  "category": "Reconciliation Adjustment",
  "description": "Auto-adjustment from reconciliation session #f0e1d2c3-b4a5-4968-8776-655443322ed0",
  "transaction_date": "2026-12-03",
  "entry_type": "estimated",
  "reconciliation_status": "adjusted",
  "reconciliation_session": "f0e1d2c3-b4a5-4968-8776-655443322ed0",
  "is_adjustment": true
}
```

| Status | Body | Cause |
|---|---|---|
| 400 | `{"detail": "This reconciliation session is already closed."}` | |
| 400 | `{"detail": "Wallet is already reconciled from 2026-10-01 to 2026-10-31."}` | the period shares a day with a closed session |
| 400 | `{"actual_balance": ["This field is required."]}` | |
| 404 | `{"detail": "No ReconciliationSession matches the given query."}` | unknown or foreign ID |

## Reopen a session
`POST /api/reconciliations/{id}/reopen/` (no body) undoes a close: it deletes the session's adjustment (never refused for funds), sets the period's `cleared` rows back to `pending`, and makes the session `open` again with `expected_balance`, `actual_balance`, `variance` and `closed_at` cleared. It returns `200` with the session. Close it again as usual.

| Status | Body | Cause |
|---|---|---|
| 400 | `{"detail": "This reconciliation session is already open."}` | |
| 400 | `{"detail": "Wallet already has an open reconciliation. Close or discard it first."}` | the account has another open session |
| 400 | `{"detail": "Reopen the later reconciliation of Wallet (2026-11-01 to 2026-11-30) first."}` | only an account's latest closed session can be reopened: a later session's opening includes this one's adjustment |
| 404 | `{"detail": "No ReconciliationSession matches the given query."}` | unknown or foreign ID |

## Update or delete a session
`GET`, `PUT`, `PATCH` and `DELETE` on `/api/reconciliations/{id}/` work like the other resources (`200` / `200` / `200` / `204`) while the session is **open**. Only `account`, `period_start` and `period_end` are writable, with the same rules as on create; `opening_balance` is computed again from the new period. Deleting an open session discards it.

A **closed** session is a record of what was booked, so `PUT`, `PATCH` and `DELETE` on it return `400`:

| Status | Body |
|---|---|
| 400 | `{"detail": "This reconciliation session is closed and can no longer be changed."}` |
| 400 | `{"detail": "This reconciliation session is closed and can no longer be deleted."}` |
