# Errors

The shapes of FinSight API error responses, what each status code means, and how a client should handle them.
Endpoint-specific messages are listed in each [reference](README.md#endpoint-index) page.

## Error body shapes
Errors come from DRF, so the body's shape depends on where the error was raised. There are **no machine-readable error codes**: use the status code and, for `400`, the keys of the body.

| Shape | When | Example |
|---|---|---|
| Field errors: `{field: [messages]}` | a request field failed validation (type, required, choices, limits, ownership) | `{"amount": ["Ensure that there are no more than 2 decimal places."]}` |
| `{"non_field_errors": [messages]}` | a rule spanning several fields failed | `{"non_field_errors": ["This row is part of a transfer or investment trade. …"]}` |
| `{"detail": message}` | a business rule failed in a service, or auth, not-found and method errors | `{"detail": "Choose two different accounts."}` |
| `{field: message}` (string, not list) | invalid `date` on holdings, or an invalid `date`/`from`/`to`/`interval` on net worth | `{"date": "Use YYYY-MM-DD."}` |
| `{param: [message]}` | a malformed UUID or date in a list filter (`?account=abc`, `?start_date=yesterday`) | `{"account": ["'abc' is not a valid ID."]}` |
| HTML page | unknown URL (`404`) and unhandled server errors (`500`) | Django's plain error page, not JSON |

A field error can hold several messages, and a `400` can name several fields at once:

```json
{
  "from_account": ["This field is required."],
  "to_account": ["This field is required."],
  "amount": ["This field is required."],
  "date": ["This field is required."]
}
```

Messages are written for end users ("Condo Unit is not a cash account."), and the web app shows them as they are. Field keys match the request field names.

## Status codes
| Status | Meaning | Body | What to do |
|---|---|---|---|
| `200 OK` | read or update succeeded | the object or list | — |
| `201 Created` | create succeeded | the new object (transfers: `{transfer_group, transactions}`) | — |
| `204 No Content` | delete succeeded | empty | — |
| `301 Moved Permanently` | URL lacks its trailing slash (`GET`) | empty, `Location` header | always use the trailing slash |
| `400 Bad Request` | validation or business-rule failure, or malformed JSON | one of the shapes above | show the message; fix the input; don't retry unchanged |
| `401 Unauthorized` | missing, expired or invalid token | `{"detail": …}` + `WWW-Authenticate: Bearer realm="api"` | get a fresh token and retry once ([authentication](authentication.md#refreshing-a-token)) |
| `404 Not Found` | no such object **for this user** | `{"detail": "No Account matches the given query."}` (transfers: `"Not found."`) | treat as deleted or never existed |
| `404 Not Found` | no such route | HTML | check the path and trailing slash |
| `405 Method Not Allowed` | method not supported here, e.g. `PATCH` on a trade | `{"detail": "Method \"PATCH\" not allowed."}` + `Allow` header | — |
| `415 Unsupported Media Type` | body sent with an unsupported `Content-Type` | `{"detail": "Unsupported media type …"}` | send `application/json` |
| `500 Internal Server Error` | unhandled error | HTML (`Server Error (500)` in production) | report it; safe to retry reads |
| `503 Service Unavailable` | health check only: database unreachable | `{"status": "unhealthy"}` | the platform should restart or replace the instance |

A request over a rate limit gets `429 Too Many Requests` with a `Retry-After` header (seconds) and `{"detail": "Request was throttled. Expected available in N seconds."}`; wait that long and retry ([limits](security.md#rate-limiting)).

The API does not return `403` for authentication problems, or `409` for conflicts (duplicates are `400` on a field such as `date` or `symbol`).

## Common messages
| Status | Message | Raised by |
|---|---|---|
| 400 | `This field is required.` | any required field |
| 400 | `"x" is not a valid choice.` | an enum field (`account_type`, `transaction_type`, `kind`, …) |
| 400 | `Ensure that there are no more than N decimal places.` / `… N digits in total.` | decimal limits ([conventions](README.md#conventions)) |
| 400 | `Ensure this value is greater than or equal to 0.01.` | transaction `amount` |
| 400 | `Invalid pk "…" - object does not exist.` | a related ID that doesn't exist or belongs to another user (the two are indistinguishable) |
| 400 | `{"detail": "This list has more than 1000 rows. Page through it with ?limit= (up to 200) and ?offset=.", "code": "page_required"}` | an unpaged list over 1,000 rows ([paging](README.md#conventions)) |
| 400 | `{"detail": "Wallet is reconciled from … to …. Reopen that reconciliation to change entries in it.", "code": "period_reconciled", "session": …, "period_start": …, "period_end": …}` | a write that would move money inside a closed reconciliation period ([transactions](reference/transactions.md#get-update-delete-a-transaction)) |
| 400 | `{"detail": "2026-12-20 is in the future. Record an entry on or after the day it happens.", "code": "future_date", "date": "2026-12-20"}` | a transaction or transfer dated after tomorrow ([transactions](reference/transactions.md#dates)) |
| 400 | `Currency must be a three-letter ISO 4217 code, e.g. PHP or USD.` | any `currency` |
| 400 | `Date has wrong format. Use one of these formats instead: YYYY-MM-DD.` | any date field in a body |
| 400 | `JSON parse error - …` (in `detail`) | malformed JSON body |
| 404 | `No <Model> matches the given query.` | detail routes for an unknown or foreign ID |

## Known gaps
This returns the wrong status today:

- A `POST`, `PUT`, `PATCH` or `DELETE` without the trailing slash returns `500` when `DEBUG=True`, and in production a `301` that loses the body.
