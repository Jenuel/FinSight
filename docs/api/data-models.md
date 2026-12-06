# Data models

Every entity the API stores: its fields, types, constraints and relationships, taken from the Django models.
Request and response fields (which differ a little: computed and write-only fields) are in the [reference](README.md#endpoint-index).

## Entity relationships
```mermaid
erDiagram
    User ||--o{ Account : owns
    User ||--o{ FxRate : owns
    User ||--o{ Security : owns
    Account ||--o{ Transaction : "posts to (CASCADE)"
    Account ||--o{ ValuationEntry : "valued by (CASCADE)"
    Account ||--o{ ReconciliationSession : "reconciled in (CASCADE)"
    Account ||--o{ InvestmentTransaction : "holds (CASCADE)"
    Account |o--o{ InvestmentTransaction : "funds, as cash_account (SET_NULL)"
    Security ||--o{ InvestmentTransaction : "traded in (PROTECT)"
    Security ||--o{ Price : "priced by (CASCADE)"
    InvestmentTransaction |o--o| Transaction : "cash leg (SET_NULL)"
    ReconciliationSession |o--o{ Transaction : "adjustment for (SET_NULL)"
```

- **Ownership:** `Account`, `FxRate` and `Security` belong to a user directly. Everything else belongs to one through its account or security. Deleting a user deletes all of their data.
- **Transfers** aren't a table. They are 2–3 `Transaction` rows sharing a `transfer_group` UUID.
- **Holdings and net worth** aren't stored. They are computed on each request from the rows below.

## Conventions
- Primary keys are UUID v4 (`id`), except Django's `User` (integer).
- Money is `Decimal(12, 2)`: up to 9,999,999,999.99. Larger values are noted per field.
- `created_at` is set on insert and `updated_at` on every save (UTC).
- Choice fields store the lower-case value shown (`savings`, `expense`, …).
- Currencies are ISO 4217 codes: three upper-case letters (`^[A-Z]{3}$`). Any well-formed code is accepted, since there is no currency table.

## User (Django `auth.User`)
| Field | Type | Notes |
|---|---|---|
| `id` | integer | exposed as `userid` on accounts |
| `username` | string | the Clerk user ID (`sub` claim), e.g. `user_2abcDEFghiJKLmnoPQRstu` |
| `email` | string | synced from the token's `email` claim when present |

Created on the user's first authenticated request; there is no sign-up endpoint.

## Account (`accounts.Account`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | primary key |
| `user` | FK → User | required; `CASCADE` |
| `name` | string ≤ 100 | required; not unique |
| `account_type` | choice | `cash`, `checking`, `savings`, `credit`, `ewallet`, `loan`, `investment`, `property`, `vehicle`, `other_asset`; default `cash` |
| `currency` | string(3) | ISO 4217; default `PHP`; can't change once the account has transactions, valuations or trades |
| `balance` | Decimal(12, 2) | **derived**: `opening_balance` + income − expense. Changed only by `Transaction.save()`/`delete()` |
| `opening_balance` | Decimal(12, 2) | the balance on `opened_on`, before any transaction; set once at creation |
| `opened_on` | date | default today (UTC) |
| `color` | string ≤ 50 | default `green`; may be blank |
| `icon` | string ≤ 50 | default `account_balance`; may be blank |
| `created_at`, `updated_at` | timestamp | — |

Ordered by `name`. Two values are **computed from `account_type`, never stored**:

| `account_type` | `classification` | `valuation_mode` | Value comes from |
|---|---|---|---|
| `cash`, `checking`, `savings`, `ewallet` | `asset` | `ledger` | `balance` |
| `credit`, `loan` | `liability` | `ledger` | `balance`, negative = amount owed |
| `property`, `vehicle`, `other_asset` | `asset` | `manual` | latest `ValuationEntry` on or before the date |
| `investment` | `asset` | `market` | holdings × latest price, converted to the account's currency |

An account with activity can't change to a type with a different `valuation_mode`.

## ValuationEntry (`accounts.ValuationEntry`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | — |
| `account` | FK → Account | required; must be a `manual` account; `CASCADE` |
| `date` | date | required; **unique per account** |
| `value` | Decimal(14, 2) | required; in the account's currency; sign not checked |
| `note` | string ≤ 200 | default empty |
| `created_at` | timestamp | — |

Ordered newest `date` first.

## Transaction (`transactions.Transaction`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | — |
| `account` | FK → Account | required; must be a `ledger` account (checked by the API); `CASCADE` |
| `transaction_type` | choice | `income` (adds to balance) or `expense` (subtracts) |
| `amount` | Decimal(12, 2) | ≥ 0.01; always positive; the direction comes from `transaction_type` |
| `category` | string ≤ 100 | free text; default `Uncategorized` |
| `description` | text | nullable |
| `transaction_date` | date | default today (UTC) |
| `entry_type` | choice | `exact` (default), `estimated`, `manual` |
| `reconciliation_status` | choice | `pending` (default), `cleared`, `adjusted`; written only by a reconciliation close |
| `reconciliation_session` | FK → ReconciliationSession | nullable; set on adjustments a close created; `SET_NULL`; read-only in the API |
| `is_adjustment` | bool | true on reconciliation adjustments; default false; read-only in the API |
| `is_backdated` | bool | a label (logged late); counted in a reconciliation like any row; default false. Nothing sets it automatically |
| `transfer_group` | UUID | nullable, indexed; shared by every row of one transfer |
| `transfer_role` | choice | nullable: `out`, `in`, `fee` (transfer rows) or `trade` (cash side of a buy or sell) |
| `created_at`, `updated_at` | timestamp | — |

Ordered by `transaction_date`, then `created_at`, newest first.

**Cash flow:** rows with `transfer_role` `out`, `in` or `trade` move balances but are **not** income or spending. `fee` rows and rows with no role are.

**Ledger guard:** bulk `delete()`, `bulk_create()`, and bulk updates of `amount`, `transaction_type` or `account` raise `LedgerBypassError`, because they would skip the balance update. The `verify_balances` command finds and repairs drift ([operations](operations.md#management-commands)).

**Categories the server writes:** `Transfer` (transfer `out`/`in` rows), `Fees` (transfer fees), `Investments` (buy and sell cash legs), `Dividends`, `Reconciliation Adjustment`.

## FxRate (`fx.FxRate`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | — |
| `user` | FK → User | `CASCADE` |
| `date` | date | required |
| `currency` | string(3) | ISO 4217; not `PHP` (the base) |
| `rate` | Decimal(18, 8) | PHP per **one** unit of `currency`; must be > 0 (database check) |
| `source` | choice | `manual` only |
| `created_at` | timestamp | — |

Unique per (`user`, `currency`, `date`). Ordered newest `date` first, then by `currency`. Conversion uses the latest rate **on or before** the date and gives `null` when there is none. Between two non-base currencies, it converts through PHP.

## Security (`investments.Security`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | — |
| `user` | FK → User | `CASCADE` |
| `symbol` | string ≤ 20 | trimmed and upper-cased by the API |
| `name` | string ≤ 200 | default empty |
| `exchange` | string ≤ 20 | default empty; stored as sent (case kept) |
| `asset_type` | choice | `etf` (default), `stock`, `fund`, `bond`, `crypto`, `other` |
| `currency` | string(3) | currency of its prices and trades; default `USD`; can't change once it has trades |
| `created_at` | timestamp | — |

Unique per (`user`, `symbol`, `exchange`). Ordered by `symbol`. Can't be deleted while it has trades (`PROTECT`).

## Price (`investments.Price`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | — |
| `security` | FK → Security | `CASCADE` |
| `date` | date | **unique per security** |
| `close` | Decimal(20, 6) | ≥ 0, in the security's currency |
| `source` | choice | `manual` only |
| `created_at` | timestamp | — |

Ordered newest `date` first.

## InvestmentTransaction (`investments.InvestmentTransaction`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | — |
| `account` | FK → Account | must be the user's `investment` account; `CASCADE` |
| `security` | FK → Security | the user's own; `PROTECT` |
| `date` | date | default today (UTC) |
| `kind` | choice | `buy`, `sell`, `dividend` |
| `quantity` | Decimal(20, 8) | units; 0 for dividends |
| `price` | Decimal(20, 6) | per unit, in the security's currency; 0 for dividends |
| `fees` | Decimal(14, 2) | ≥ 0 |
| `amount` | Decimal(14, 2) | total in the security's currency: cost including fees (buy), proceeds minus fees (sell), cash received (dividend) |
| `cash_account` | FK → Account | nullable; a `ledger` account the cash moved in or out of; `SET_NULL` |
| `cash_amount` | Decimal(14, 2) | nullable; the cash leg in the cash account's currency |
| `cash_transaction` | one-to-one → Transaction | nullable; the cash leg row; `SET_NULL` |
| `note` | string ≤ 200 | default empty |
| `created_at` | timestamp | — |

Ordered by `date`, then `created_at`, newest first. Create and delete only: deleting a trade also deletes its cash leg.

## ReconciliationSession (`reconciliation.ReconciliationSession`)
| Field | Type | Constraints and meaning |
|---|---|---|
| `id` | UUID | — |
| `account` | FK → Account | the user's own; `CASCADE` |
| `period_start` | date | required |
| `period_end` | date | nullable; not before `period_start`; **set to today (UTC) on close when empty** |
| `opening_balance` | Decimal(12, 2) | computed: the ledger balance at the end of the day before `period_start`; set on open and again on close |
| `expected_balance` | Decimal(12, 2) | set on close: opening + the period's income − expense, excluding adjustments and back-dated rows |
| `actual_balance` | Decimal(12, 2) | set on close: the statement balance |
| `variance` | Decimal(12, 2) | set on close: actual − expected |
| `status` | choice | `open` (default) or `closed` |
| `created_at`, `closed_at` | timestamp | — |

Ordered newest first (`created_at`). The API allows one open session per account, on ledger accounts only, and no period that shares a day with a closed session of the same account; a closed session is read-only.
