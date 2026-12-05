# Reconciliations

Endpoints for checking an account against a statement (`/api/reconciliations/`). You open a session with an opening balance and later close it with the statement balance; the API books an adjustment for any difference.
Examples use `$API` and `$TOKEN` as in [accounts](accounts.md).

## Lifecycle
1. **Open:** `POST /api/reconciliations/` with a ledger account, the period start, optionally the period end, and the opening balance (usually the previous session's `actual_balance`). An account can have only one open session.
2. **Review:** list the period's pending rows with `GET /api/transactions/?account={id}&start_date={period_start}&end_date={period_end}&reconciliation_status=pending`.
3. **Close:** `POST /api/reconciliations/{id}/close/` with `actual_balance`, the statement balance. In one database transaction the API:
   - keeps the session's `period_end`, or sets it to **today (UTC)** when the session has none;
   - computes `expected_balance` = `opening_balance` + income − expense of the account's transactions dated `period_start` through `period_end`. Rows with `is_adjustment` or `is_backdated` are excluded; transfer and trade rows are included, because they move the balance;
   - sets `variance` = `actual_balance − expected_balance`, `status` = `closed` and `closed_at`;
   - if `variance` ≠ 0, creates an **adjustment** transaction on the account: `income` when positive and `expense` when negative, with `amount` = |variance|, category `Reconciliation Adjustment`, `is_adjustment: true`, `reconciliation_status: "adjusted"`, `entry_type: "estimated"`, and `reconciliation_session` = this session. It's dated `period_end` and moves the balance like any transaction;
   - marks the period's `pending`, non-adjustment rows `cleared`, including back-dated ones.

A closed session is read-only: it can't be closed again, edited or deleted.

## Fields
| Field | Type | In | Rules |
|---|---|---|---|
| `id` | UUID | response | — |
| `account` | UUID | request, response | **required**; the caller's ledger account, with no other open session |
| `account_details` | object | response | `{id, name, currency}` |
| `period_start` | date | request, response | **required** |
| `period_end` | date \| null | request, response | optional; not before `period_start`; set to today on close when empty |
| `opening_balance` | decimal string | request, response | **required**; 2 places |
| `expected_balance`, `actual_balance`, `variance` | decimal string \| null | response | `null` until closed |
| `status` | `open` \| `closed` | response | — |
| `created_at`, `closed_at` | timestamp | response | `closed_at` is `null` until closed |

## List and open sessions
`GET /api/reconciliations/` returns sessions newest first. Optional filters: `account` (UUID) and `status` (`open` or `closed`).

```sh
curl -s -X POST "$API/reconciliations/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"account": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "period_start": "2026-11-01", "opening_balance": "25000.00"}'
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
| 400 | `{"account": ["You do not have permission to access this account."]}` | another user's account |
| 400 | `{"account": ["Invalid pk \"…\" - object does not exist."]}` | unknown account |
| 400 | `{"account": ["House is valued manual, not by transactions, so it has nothing to reconcile."]}` | a manual or investment account |
| 400 | `{"account": ["Wallet already has an open reconciliation. Close or discard it first."]}` | the account already has an open session |
| 400 | `{"period_end": ["The period has to end after it starts."]}` | |
| 400 | `{"period_start": ["This field is required."], "opening_balance": ["This field is required."]}` | missing fields |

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
| 400 | `{"actual_balance": ["This field is required."]}` | |
| 404 | `{"detail": "No ReconciliationSession matches the given query."}` | unknown or foreign ID |

## Update or delete a session
`GET`, `PUT`, `PATCH` and `DELETE` on `/api/reconciliations/{id}/` work like the other resources (`200` / `200` / `200` / `204`) while the session is **open**. Only `account`, `period_start`, `period_end` and `opening_balance` are writable, with the same rules as on create. Deleting an open session discards it.

A **closed** session is a record of what was booked, so `PUT`, `PATCH` and `DELETE` on it return `400`:

| Status | Body |
|---|---|
| 400 | `{"detail": "This reconciliation session is closed and can no longer be changed."}` |
| 400 | `{"detail": "This reconciliation session is closed and can no longer be deleted."}` |
