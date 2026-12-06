# Net worth

`GET /api/net-worth/` values every account at a series of dates and returns assets, liabilities and net worth in PHP. It also returns each account's value at the last date.
Nothing is stored; each request recomputes from the ledger, valuations, trades, prices and FX rates. Examples use `$API` and `$TOKEN` as in [accounts](accounts.md).

## How accounts are valued
| `valuation_mode` | Value on a date |
|---|---|
| `ledger` | `opening_balance` (from `opened_on`) + every transaction dated on or before the date |
| `manual` | the latest valuation on or before the date (0 if none yet) |
| `market` | for each holding: units on the date × latest price on or before it, converted from the security's currency to the account's |

Then each value is converted to PHP with the rate on or before the date. An account is counted from `opened_on`, or from its earliest transaction, valuation or trade if that is earlier.

## Request
| Query param | Default | Rules |
|---|---|---|
| `from` | the user's earliest activity or `opened_on` (today if none) | `YYYY-MM-DD`; must be on or before `to` |
| `to` | today (UTC) | `YYYY-MM-DD` |
| `interval` | `month` | `day`, `week` or `month` |

The dates sampled ("points"):
- **`month`**: the last day of each month that ends before `to`, starting with `from`'s month, then `to` itself.
- **`week`**: each Sunday on or after `from` and before `to`, then `to`.
- **`day`**: every day from `from` to `to`.

At most **400 points** per request; a longer range is a `400` (`That range has more than 400 points; …`). Use a wider interval or a shorter range. The API stops counting at 401, so even a range over thousands of years is refused cheaply. This endpoint also has a tighter rate limit, 60 requests a minute per user ([limits](../security.md#rate-limiting)).

```sh
curl -s "$API/net-worth/?from=2026-10-01&to=2026-12-03&interval=month" -H "Authorization: Bearer $TOKEN"
```

## Response
`200 OK`:
```json
{
  "base_currency": "PHP",
  "interval": "month",
  "from": "2026-10-01",
  "to": "2026-12-03",
  "points": [
    { "date": "2026-10-31", "assets": "3542437.50", "liabilities": "4200.00", "net_worth": "3538237.50", "complete": true },
    { "date": "2026-11-30", "assets": "3736615.06", "liabilities": "4200.00", "net_worth": "3732415.06", "complete": true },
    { "date": "2026-12-03", "assets": "3734600.06", "liabilities": "2200.00", "net_worth": "3732400.06", "complete": true }
  ],
  "accounts": [
    { "id": "5e4d3c2b-1a09-4f8e-9d7c-6b5a4f3e2d43", "name": "Condo Unit", "account_type": "property",
      "classification": "asset", "valuation_mode": "manual", "currency": "PHP", "value": "3650000.00", "value_base": "3650000.00" },
    { "id": "3f6c2a1e-8b4d-4c2a-9e1f-0a7b5c3d2e10", "name": "Everyday Savings", "account_type": "savings",
      "classification": "asset", "valuation_mode": "ledger", "currency": "PHP", "value": "60205.00", "value_base": "60205.00" },
    { "id": "9a1b2c3d-4e5f-4a6b-8c7d-0e1f2a3b4c32", "name": "Rewards Card", "account_type": "credit",
      "classification": "liability", "valuation_mode": "ledger", "currency": "PHP", "value": "-2200.00", "value_base": "-2200.00" },
    { "id": "7d2e9b40-1c3a-4f5e-8a6b-2c9d0e1f3a21", "name": "Travel Wallet", "account_type": "ewallet",
      "classification": "asset", "valuation_mode": "ledger", "currency": "USD", "value": "419.70", "value_base": "24395.06" }
  ],
  "missing_rates": []
}
```

| Field | Meaning |
|---|---|
| `points[].assets` | sum of asset accounts in PHP |
| `points[].liabilities` | amount owed on credit cards and loans, as a **positive** number |
| `points[].net_worth` | `assets − liabilities` |
| `points[].complete` | `false` when at least one account couldn't be converted for lack of an FX rate. **That account is left out of the point's totals**; the totals are not zero-filled |
| `accounts[]` | every account at `to` (the example omits an investment account worth 0.00): `value` in its own currency (signed; liabilities negative), `value_base` in PHP or `null` without a rate. Sorted by name |
| `missing_rates[]` | one entry per currency that lacked a rate: `{currency, needed_on}`, where `needed_on` is the first point that needed it |

In another state, with a EUR account and no EUR rate (other fields omitted):
```json
{
  "points": [
    { "date": "2026-11-30", "assets": "3736615.06", "liabilities": "0.00", "net_worth": "3736615.06", "complete": false },
    { "date": "2026-12-03", "assets": "3741395.06", "liabilities": "0.00", "net_worth": "3741395.06", "complete": false }
  ],
  "missing_rates": [ { "currency": "EUR", "needed_on": "2026-11-30" } ]
}
```
Adding a EUR rate dated on or before `2026-11-30` ([FX rates](fx-rates.md)) completes every point.

## Errors
| Status | Body | Cause |
|---|---|---|
| 400 | `{"interval": "One of day, week, month."}` | unknown interval |
| 400 | `{"from": "Use YYYY-MM-DD."}` (or `to`) | bad date |
| 400 | ``{"detail": "`from` must be on or before `to`."}`` | reversed range |
| 400 | `{"detail": "That range has 2529 points; use a wider interval (max 400)."}` | too many points |
