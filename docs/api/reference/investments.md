# Investments and holdings

Endpoints for securities, closing prices, trades (buy, sell, dividend) and the holdings computed from them.
Holdings are never stored: every request recomputes them from the trades, using average cost. Examples use `$API` and `$TOKEN` as in [accounts](accounts.md).

## Securities
Something the user holds units of. Its `currency` is the currency of its prices and trades. A US-listed ETF is in USD even when it's bought from a PHP account.

| Field | Type | Rules |
|---|---|---|
| `id` | UUID | response |
| `symbol` | string | **required**; ≤ 20; trimmed and upper-cased (`" vt "` → `VT`) |
| `name` | string | ≤ 200; default empty |
| `exchange` | string | ≤ 20; default empty; case-sensitive |
| `asset_type` | enum | `etf` (default), `stock`, `fund`, `bond`, `crypto`, `other` |
| `currency` | string | ISO 4217, case-insensitive; default `USD`; can't change once the security has trades |
| `created_at` | timestamp | response |

`symbol` + `exchange` must be unique per user. The comparison on `exchange` is case-sensitive (`TODO: confirm` that's intended).

| Request | Success | Notes |
|---|---|---|
| `GET /api/securities/` | `200` | sorted by `symbol`; no filters |
| `POST /api/securities/` | `201` | |
| `GET`, `PUT`, `PATCH`, `DELETE /api/securities/{id}/` | `200` / `200` / `200` / `204` | delete also removes its prices |

```sh
curl -s -X POST "$API/securities/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"symbol": "VT", "name": "Vanguard Total World Stock ETF", "exchange": "NYSEARCA", "asset_type": "etf", "currency": "USD"}'
```
```json
{
  "id": "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8ba9",
  "symbol": "VT",
  "name": "Vanguard Total World Stock ETF",
  "exchange": "NYSEARCA",
  "asset_type": "etf",
  "currency": "USD",
  "created_at": "2026-12-03T06:15:42.710716Z"
}
```

| Status | Body | Cause |
|---|---|---|
| 400 | `{"symbol": ["You already have VT on this exchange."]}` | duplicate |
| 400 | `{"currency": ["Currency cannot change once the security has trades."]}` | |
| 400 | `{"detail": "VT has trades. Delete them first."}` | `DELETE` while it has trades |
| 404 | `{"detail": "No Security matches the given query."}` | unknown or foreign ID |

## Prices
One closing price per security per date, typed in by hand.

| Field | Type | Rules |
|---|---|---|
| `id` | UUID | response |
| `security` | UUID | **required**; the caller's security |
| `date` | date | **required**; unique per security |
| `close` | decimal string | **required**; ≥ 0; up to 6 decimal places, in the security's currency |
| `source` | string | response; always `manual` |
| `created_at` | timestamp | response |

| Request | Success | Notes |
|---|---|---|
| `GET /api/prices/?security={id}` | `200` | newest `date` first; `security` filter optional |
| `POST /api/prices/` | `201` | |
| `GET`, `PUT`, `PATCH`, `DELETE /api/prices/{id}/` | `200` / `200` / `200` / `204` | |

```sh
curl -s -X POST "$API/prices/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"security": "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8ba9", "date": "2026-11-28", "close": "128.415"}'
```
```json
{
  "id": "0e1f2a3b-4c5d-4e6f-9a7b-8c9d0e1f2aba",
  "security": "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8ba9",
  "date": "2026-11-28",
  "close": "128.415000",
  "source": "manual",
  "created_at": "2026-12-03T06:15:42.722681Z"
}
```

| Status | Body | Cause |
|---|---|---|
| 400 | `{"date": ["VT already has a price for 2026-11-28."]}` | duplicate date |
| 400 | `{"security": ["Invalid pk \"…\" - object does not exist."]}` | unknown **or another user's** security |
| 400 | `{"close": ["Ensure that there are no more than 6 decimal places."]}` | |

## Investment transactions
A buy, sell or dividend in an `investment` account. Optionally the same request moves the cash in or out of a ledger account (`cash_account`). That cash row is written in the same database transaction, so the two sides can't disagree. Trades can be **created, read and deleted, but not updated** (`PUT`/`PATCH` → `405`); to fix one, delete it and record it again.

| Field | Type | Rules |
|---|---|---|
| `id` | UUID | response |
| `account` | UUID | **required**; the caller's `investment` account |
| `security` | UUID | **required**; the caller's security |
| `kind` | enum | **required**; `buy`, `sell`, `dividend` |
| `date` | date | default today (UTC) |
| `quantity` | decimal string | buy/sell: **required**, > 0, up to 8 places. Dividend: ignored (stored as 0) |
| `price` | decimal string | buy/sell: per unit, ≥ 0, up to 6 places. Dividend: ignored |
| `fees` | decimal string | ≥ 0, 2 places; default 0; in the security's currency |
| `amount` | decimal string | dividend: **required**, > 0, the cash received. Buy/sell: ignored on input; the response gives the computed total |
| `cash_account` | UUID \| null | optional; the caller's `ledger` account the cash moved through |
| `cash_amount` | decimal string \| null | the cash in `cash_account`'s currency. **Required when that currency differs from the security's**; otherwise defaults to `amount` |
| `cash_transaction` | UUID \| null | response; the cash row created on `cash_account` |
| `note` | string | ≤ 200 |
| `created_at` | timestamp | response |

### What a trade computes
| `kind` | `amount` | Cash row on `cash_account` |
|---|---|---|
| `buy` | quantity × price + fees | `expense`, category `Investments`, `transfer_role: "trade"`; not counted as spending |
| `sell` | quantity × price − fees (must be ≥ 0) | `income`, category `Investments`, `transfer_role: "trade"`; not counted as income |
| `dividend` | as sent | `income`, category `Dividends`, no role; **is** income |

Amounts are rounded half-up to 2 places. The cash row's description is `"<Kind> <SYMBOL>"`, plus `": <note>"` when there is a note.

### Record a trade
`POST /api/investment-transactions/`

```sh
curl -s -X POST "$API/investment-transactions/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"account": "2b3c4d5e-6f70-4a81-9b2c-3d4e5f607154", "security": "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8ba9",
       "kind": "sell", "date": "2026-11-20", "quantity": "1", "price": "130", "fees": "1.00",
       "cash_account": "7d2e9b40-1c3a-4f5e-8a6b-2c9d0e1f3a21"}'
```

`201 Created`:
```json
{
  "id": "1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4ecb",
  "account": "2b3c4d5e-6f70-4a81-9b2c-3d4e5f607154",
  "security": "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8ba9",
  "date": "2026-11-20",
  "kind": "sell",
  "quantity": "1.00000000",
  "price": "130.000000",
  "fees": "1.00",
  "amount": "129.00",
  "cash_account": "7d2e9b40-1c3a-4f5e-8a6b-2c9d0e1f3a21",
  "cash_amount": "129.00",
  "cash_transaction": "d4e5f6a7-b8c9-4d0e-9f1a-2b3c4d5e6fdc",
  "note": "",
  "created_at": "2026-12-03T06:15:56.253791Z"
}
```

Validation failures from the trade rules come back as `400 {"detail": …}`:

| `detail` | Cause |
|---|---|
| `Everyday Savings is not an investment account.` | `account` isn't an `investment` account |
| `Quantity must be greater than zero.` / `Price cannot be negative.` / `Fees cannot be negative.` | |
| `Enter the dividend amount received.` | dividend without a positive `amount` |
| `Fees are larger than the sale proceeds.` | sell total below 0 |
| `You held 3.5 VT on 2026-11-20; cannot sell 4.` | selling more than was held **on that date** in that account |
| `Selling 5 VT on 2026-02-01 would leave you 5 short on 2026-03-01, when a later sell needs them. Delete or change that sell first.` | a back-dated sell that leaves a later sell short: the whole timeline is checked |
| `VT trades in USD but Everyday Savings is in PHP: enter the cash amount in PHP.` | currencies differ and no `cash_amount` |
| `Everyday Savings is not a cash account.` | `cash_account` is manual or investment |
| `Cash amount must be greater than zero.` | |
| `2026-12-20 is in the future. Record a trade on or after the day it happens.` | `date` after tomorrow (server day, UTC) |

Send `request_id` (a UUID made once per trade) to make the create safe to retry: a repeat with the same id records one trade and one cash leg, and returns the first response with `Idempotent-Replayed: true`.

An unknown or foreign `account`, `security` or `cash_account` gives `400 {"<field>": ["Invalid pk \"…\" - object does not exist."]}`.

The oversell check replays every buy and sell of the security in the account, in date order with the new sell after the trades already on its date, and refuses if the position drops below zero at any point. It runs with the investment account locked, so two sells sent at once can't both pass. A trade's cash leg is never refused because a fund pocket on the cash account is short: it uses Unassigned, which may go below zero.

### List and read trades
`GET /api/investment-transactions/` returns trades sorted by `date`, newest first (then newest `created_at`). Optional filters: `account`, `security`, `kind`. `GET /api/investment-transactions/{id}/` returns one trade.

```sh
curl -s "$API/investment-transactions/?account=2b3c4d5e-6f70-4a81-9b2c-3d4e5f607154&kind=buy" -H "Authorization: Bearer $TOKEN"
```

### Delete a trade
`DELETE /api/investment-transactions/{id}/` returns `204`. It deletes the trade and its cash row, which reverses the cash account's balance. Deleting a **buy** is refused when the remaining trades would leave a later sell short:

```json
{ "detail": "Deleting this buy would leave later sells without shares. Delete those sells first." }
```

## Holdings
`GET /api/holdings/` returns one row per investment account and security that still has units, realized gains or dividends.

| Query param | Default | Rules |
|---|---|---|
| `date` | today (UTC) | `YYYY-MM-DD`; trades after it are ignored. Anything else → `400 {"date": "Use YYYY-MM-DD."}` |
| `account` | all accounts | investment account UUID (malformed → `400`) |

```sh
curl -s "$API/holdings/?date=2026-12-03" -H "Authorization: Bearer $TOKEN"
```

`200 OK` (after buying 2.5 VT at 120 plus a fee of 1, buying 1 at 125, selling 1 at 130 minus a fee of 1, and receiving a 3.20 dividend):
```json
{
  "date": "2026-12-03",
  "base_currency": "PHP",
  "holdings": [
    {
      "account": "2b3c4d5e-6f70-4a81-9b2c-3d4e5f607154",
      "account_name": "Brokerage",
      "security": "6f7a8b9c-0d1e-4f2a-8b3c-4d5e6f7a8ba9",
      "symbol": "VT",
      "name": "Vanguard Total World Stock ETF",
      "asset_type": "etf",
      "currency": "USD",
      "quantity": "2.5",
      "cost": "304.29",
      "average_cost": "121.714286",
      "price": "128.415000",
      "price_date": "2026-11-28",
      "price_source": "price",
      "market_value": "321.04",
      "market_value_base": "18660.45",
      "unrealized_gain": "16.75",
      "realized_gain": "7.29",
      "dividends": "3.20"
    }
  ]
}
```

| Field | Meaning |
|---|---|
| `quantity` | units held, without trailing zeros |
| `cost` | remaining cost basis (average cost: a sell removes cost in proportion to the units sold) |
| `average_cost` | `cost / quantity`, 6 places; `null` when nothing is held |
| `price`, `price_date` | latest typed price on or before `date`, or the latest trade price if that's newer; `null` if neither exists |
| `price_source` | `price` (typed in), `trade` (last trade's price), or `null` |
| `market_value` | `quantity × price` in the security's currency; `null` without a price |
| `market_value_base` | the same in PHP; `null` without a price or FX rate |
| `unrealized_gain` | `market_value − cost`; `null` without a price |
| `realized_gain` | sum over sells of (proceeds after fees − cost removed) |
| `dividends` | dividends received |

Rows are sorted by `account_name`, then `symbol`. Money values are in the security's currency unless named `_base`.
