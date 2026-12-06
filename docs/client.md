# Client

How the Next.js app in `client/` gets, holds and sends data: the mock/API switch, the API layer, state, error handling and money rules.
Read this before changing anything under `client/lib/` or how a screen loads or saves data. Animation rules are in [motion](motion.md).

## Conventions
- Every component is a client component (`'use client'`). The `@/` alias maps to `client/`.
- Styling: design classes from `app/globals.css` (`card`, `btn`, `sheet`, `seg`, …) plus Tailwind utilities; `cn()` from `lib/utils.ts`.
- Domain types are camelCase (`lib/types.ts`). snake_case exists only inside `ApiService`. Fix any API shape difference there, not in components.
- Screens read and change data only through `useFinance()`. They never import a service.
- Async actions in screens go through `useAction()` (`components/ui/bits.tsx`): it tracks `busy`, reports the error string, and toasts on success. Destructive actions ask first with `useConfirm()`.
- Lint includes the React Compiler rules. `react-hooks/set-state-in-effect` flags calling any state-setting function from an effect body, even after an `await`. Set state in promise callbacks instead (see `FinanceProvider`).

## Data source: mock or API
`NEXT_PUBLIC_DATA_SOURCE` (inlined at build time) picks the backend in `lib/services/data-service.ts`:

| Value | Service | Notes |
|---|---|---|
| `api` | `ApiService` | Django API + Clerk. Requires the Clerk publishable key. |
| `local` or unset | `LocalStorageService` | The mock: `localStorage` key `pragmatic-finance-data`, seeded by `generateMockData()`. No network, no Clerk. |

The guest demo ("Try the demo", `localStorage['finsight-guest-mode']`) always uses `LocalStorageService`, even in an API build. `isBrowserStorageMode()` is true for local builds and guests; the shell then shows a "saved only in this browser" banner.

Both services implement the same `DataService` interface. `lib/valuation.ts` mirrors the server's valuation, FX and holdings rules so the mock gives the same numbers.

## API layer (`lib/services/api-service.ts`)
- Base URL: `NEXT_PUBLIC_API_URL`, default `http://127.0.0.1:8000/api`. It **must end in `/api`**; paths like `/accounts/` are appended.
- `request()` is the only place that calls `fetch`:
  - gets a token from the `TokenGetter`; no token → `ApiError('auth')` without sending
  - sends `Authorization: Bearer <token>` and `Accept: application/json`; `Content-Type` only when there is a body
  - on 401, retries once with `getToken({ skipCache: true })`, then throws `ApiError('auth')`
  - no response at all (server down, wrong URL, CORS, offline) → `ApiError('network')` naming the base URL
  - other non-2xx → `ApiError('http', status)` with DRF's message flattened by `readableError()`; 5xx gets a generic message. A body with `detail` (fund rule errors are `{detail, code, ...numbers}`) shows only the detail
- `ApiError.kind` is `'network' | 'auth' | 'http'`.
- Mappers convert each `Api*` interface to its domain type. Money strings → `parseMoney` / `parseMoneyOrNull`; quantities, unit prices and rates → `parseDecimal`.
- Outgoing values: money → `toApiMoney` (2 decimals); FX rates and quantities → `toApiDecimal(v, 8)`; unit prices and closes → `toApiDecimal(v, 6)`. The backend rejects extra decimals with a 400.
- Fields the API sends but the client ignores (`account_details`, `userid`, `updated_at`, `source`, `base_currency`) are deliberately unmapped. `tags` doesn't exist server-side and is always `[]`.

The endpoint list is in [backend](backend.md#endpoints).

## State (`lib/context.tsx`)
- `FinanceProvider` loads `fetchState()` once (accounts, transactions, FX rates, valuations, securities, prices, trades, reconciliations, funds). In API mode each list is loaded page by page (`fetchAll()` in `api-service.ts`, 200 rows a page, three requests at a time), because the API refuses unpaged lists over 1,000 rows. Categories are client-side: `DEFAULT_CATEGORIES` are the ones a user can pick, and `SYSTEM_CATEGORIES` are the names the server writes (`Transfer`, `Fees`, `Investments`, `Dividends`, `Reconciliation Adjustment`). `ALL_CATEGORIES` combines the two for labels, colours and filters.
- Every mutation runs through `mutate(label, affects, action)`: call the service, then reload only the lists in `affects` (`fetchState(parts)`) and merge them into `state`. `affects` must include every list whose derived values can change. A new FX rate, for example, changes account values and every row's `amountBase`, so it lists `fxRates`, `accounts` and `transactions`. Balances and converted values are never computed optimistically.
- `dataVersion` goes up after every load and every saved change. Views that fetch their own data depend on it: the dashboard's extras, and the transactions page.
- The transactions page loads pages with `listTransactions({ search, kind, accountId, category, limit, offset })`. That is `GET /api/transactions/?limit=` in API mode, and the same filters and totals over `localStorage` in local mode. Totals cover every matching row, not only the loaded ones (LIST-07).
- Funds (`lib/funds.tsx`): `state.funds` holds every fund; `useFunds().fundsOf(accountId)` gives an account's active ones. A new transaction picks its pocket with `fundId` (null is Unassigned) or a deposit's `fundSplit`; the server books it in the same write as the balance and refuses an overspend. Leaving both out uses Unassigned; edits never send them, so a row keeps its pockets. Every ledger change lists `funds` in `affects`. `addFund` and `moveFunds` are the fund writes; the Funds page loads the fund ledger with `listFundLedger(accountId)` on `dataVersion` and groups rows into passbook lines with `fundEntries()`. The API stores fund colours by name (`green`); `FUND_COLORS` maps them to hex. In local mode, `lib/services/local-funds.ts` applies the server's fund rules to the stored ledger.
- Net worth series and holdings are fetched on demand by screens (`getNetWorthSeries`, `getHoldings`, stable identities) and re-fetched when `state` changes.

## Loading and error states
| State | Where | Shown as |
|---|---|---|
| first load running | `isLoaded === false` | loader in `MainContent` (`app/page.tsx`) |
| first load failed | `error` + `errorKind` | error card; "Sign in again" for `auth`, otherwise "Try again" → `reload()` |
| save failed | the mutation rejects | the form's inline error via `useAction` |
| save worked, reload failed | `refreshError` | warning banner with "Reload"; the save is **not** reported as failed, to avoid duplicates |
| screen-level fetch failed | net worth / investments / transactions `loadError` | inline `ErrorNote`; figures show "—", not zero |
| dashboard extra failed | `nwError` / `holdingsError` in `dashboard-page.tsx` | a "Needs a look" row with the message and a Retry button |

## Money (`lib/money.ts`, `lib/ledger.ts`)
- Totals add integer centavos: `sumMoney`, `subMoney`. Never `parseFloat` and `reduce` money.
- `formatMoney(amount, currency, { signed, absolute, compact })`; never hard-code a symbol. JPY shows no decimals. `null` formats as "—".
- Cross-account totals use the server's PHP values (`amountBase`, `currentValueBase`). `null` means a missing FX rate: count and surface it (`inBaseCurrency()` returns `missing`).
- `isCashflow()` excludes transfer and trade legs from income and spending; `fee` legs count. `isLedgerAccount()` is the cash-account test.
- `netWorthBase()` / `cashBase()` give the headline totals.

## Other modules
- `lib/quick-log-parser.tsx`: `parseQuickLog()` turns `50 food for lunch on Jun 1` or `+4500 salary from checking` into a transaction draft.
- `lib/design.ts`: category colours and labels, nav items, icons, date labels, `guessType()` (account type from name keywords, then from a known institution), last-export reminder.
- `lib/institutions.ts`: the preset banks, e-wallets and brokers offered when opening an account (ACC-02), with `matchInstitution()` and `searchInstitutions()` for name matching (ACC-03).
- `lib/ledger.ts` `isOrphanedTradeLeg()`: a trade cash leg with no trade behind it. The locked-entry sheet offers to delete it, as the API allows.
- `components/pages/data-page.tsx`: JSON export and a ZIP of CSVs, theme toggle.
