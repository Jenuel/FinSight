# FX rates

Endpoints for the caller's hand-typed exchange rates (`/api/fx-rates/`). Each rate is how many PHP one unit of a currency was worth on a date.
Every PHP figure the API returns (`amount_base`, `current_value_base`, `market_value_base`, net worth) is converted with these rates. Examples use `$API` and `$TOKEN` as in [accounts](accounts.md).

## How conversion works
- A conversion uses the **latest rate on or before** the date in question. A rate from 2026-01-01 still applies on 2026-11-30 if no newer rate exists.
- With **no rate on or before the date**, the converted value is `null` (or, in net worth, the account is left out and the currency listed in `missing_rates`). The API never guesses or uses 1.
- PHP needs no rate. Converting between two other currencies goes through PHP: amount × rate(from) ÷ rate(to).
- Results are rounded half-up to 2 decimal places.
- Rates are private to each user; there is no shared rate table and no automatic feed.

## Fields
| Field | Type | In | Rules |
|---|---|---|---|
| `id` | UUID | response | — |
| `currency` | string | request, response | **required**; ISO 4217, case-insensitive; not `PHP` |
| `date` | date | request, response | **required**; one rate per currency per date |
| `rate` | decimal string | request, response | **required**; > 0; up to 18 digits with 8 decimal places |
| `base_currency` | string | response | always `PHP` |
| `source` | string | response | always `manual` |
| `created_at` | timestamp | response | — |

## Endpoints
| Request | Success | Notes |
|---|---|---|
| `GET /api/fx-rates/` | `200` | newest `date` first, then by `currency`. Filter `?currency=usd` (case-insensitive) |
| `POST /api/fx-rates/` | `201` | |
| `GET /api/fx-rates/{id}/` | `200` | |
| `PUT`, `PATCH /api/fx-rates/{id}/` | `200` | the same rules as create; the duplicate check skips the rate being edited |
| `DELETE /api/fx-rates/{id}/` | `204` | values that relied on it may become `null` |

```sh
curl -s -X POST "$API/fx-rates/" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"currency": "USD", "date": "2026-01-01", "rate": "58.12500000"}'
```

`201 Created`:
```json
{
  "id": "4a5b6c7d-8e9f-4a0b-9c1d-2e3f4a5b6c98",
  "date": "2026-01-01",
  "currency": "USD",
  "base_currency": "PHP",
  "rate": "58.12500000",
  "source": "manual",
  "created_at": "2026-12-03T06:15:42.407068Z"
}
```

```sh
curl -s "$API/fx-rates/?currency=usd" -H "Authorization: Bearer $TOKEN"
```
returns `200 OK` with an array of rates in the shape above.

## Errors
| Status | Body | Cause |
|---|---|---|
| 400 | `{"date": ["There is already a USD rate for 2026-01-01. Edit that one instead."]}` | duplicate currency and date |
| 400 | `{"currency": ["PHP is the base currency; its rate is always 1."]}` | |
| 400 | `{"rate": ["Rate must be greater than zero."]}` | |
| 400 | `{"rate": ["Ensure that there are no more than 8 decimal places."]}` | round to 8 places before sending |
| 400 | `{"currency": ["Currency must be a three-letter ISO 4217 code, e.g. PHP or USD."]}` | |
| 404 | `{"detail": "No FxRate matches the given query."}` | unknown or foreign ID |
