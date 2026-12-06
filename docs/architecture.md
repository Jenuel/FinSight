# Architecture

How FinSight fits together: the request path from the browser to the database, and which directory owns what.
Read this for orientation. For rules inside each side, see [backend](backend.md) and [client](client.md).

## Request flow (API mode)
1. The browser loads `client/app/page.tsx`, one client component that switches screens with `activeTab` state (no per-page URLs).
2. A screen calls a method from `useFinance()` (`client/lib/context.tsx`).
3. The context calls the `DataService` chosen by `getDataService()` (`client/lib/services/data-service.ts`): `ApiService` in API mode.
4. `ApiService` (`client/lib/services/api-service.ts`) gets a Clerk token, sends `Authorization: Bearer <JWT>` to `${NEXT_PUBLIC_API_URL}/...`, and maps the JSON to camelCase types (`client/lib/types.ts`).
5. Django (`backend/config/urls.py`) routes `/api/...` to a DRF viewset. `ClerkJWTAuthentication` (`backend/accounts/authentication.py`) verifies the token and maps it to a Django `User`.
6. The viewset scopes every query to `request.user`. Writes go through serializers and service functions that keep the ledger consistent.
7. After any mutation the client reloads the lists that change can affect, so balances and converted values always come from the server.

In **local mode** (and the guest demo) step 3 picks `LocalStorageService` instead: no network, data in `localStorage`, same `DataService` interface. See [client](client.md#data-source-mock-or-api).

## Backend layout (`backend/`)
| Path | Owns |
|---|---|
| `config/` | `settings.py` (env-driven), `urls.py` (routes + `/api/health/`), `settings_test.py` (in-memory SQLite) |
| `accounts/` | `Account`, `ValuationEntry`, Clerk auth class, `verify_balances` command (`management/commands/`) |
| `transactions/` | `Transaction` (balance maintenance), filterable list API, transfers (`services.py`) |
| `reconciliation/` | `ReconciliationSession` and its `close` action |
| `fx/` | `FxRate`, `RateBook` / `convert()` |
| `investments/` | `Security`, `Price`, `InvestmentTransaction`, trade service, holdings view |
| `networth/` | `Valuer` and the net worth series endpoint |

Each app has its own `urls.py` with a DRF `DefaultRouter`, mounted under `api/`.

## Client layout (`client/`)
| Path | Owns |
|---|---|
| `app/layout.tsx` | fonts, theme class, `ClerkProvider` (API mode only) |
| `app/page.tsx` | app shell: login gating, sidebar, header, `N` hotkey, loading / load-error / refresh banners |
| `app/globals.css` | design tokens and component classes (`card`, `btn`, `sheet`, …); see [motion](motion.md) |
| `components/pages/` | one component per screen: dashboard, accounts, transactions, net worth, investments, analytics, reconcile, data & settings, plus `auth-page.tsx` |
| `components/ledger-modals.tsx` | quick log, transaction slip (new/edit), transfer slip, locked-entry sheet; shared by every screen |
| `components/ui/` | `modal.tsx` (`ModalShell`, `Sheet`), `bits.tsx` (icons, toast, confirm sheet, `useAction`) |
| `lib/context.tsx` | `FinanceProvider` / `useFinance()`: global state and every mutation |
| `lib/services/` | `data-service.ts` (interface, mode switch), `api-service.ts` (HTTP), `local-storage-service.ts` (offline store + seed) |
| `lib/auth.tsx` | the only Clerk touchpoint; `useAppAuth()` |
| `lib/money.ts`, `lib/ledger.ts`, `lib/valuation.ts` | exact money math, cashflow/classification helpers, offline valuation rules |
| `lib/design.ts` | presentation helpers: colours, icons, labels, keyword account-type guess |
| `lib/quick-log-parser.tsx` | `parseQuickLog()` for one-line entry |
| `proxy.ts` | Next 16's middleware file; runs Clerk middleware in API mode only, and sets the per-request nonce Content-Security-Policy in both modes |

## Infrastructure
- API: Docker image from `backend/Dockerfile`, deployed to Render (`render.yaml`).
- Web app: `client/` on Vercel.
- Database: hosted Postgres (Supabase) in production.
- CI: `.github/workflows/ci.yml`.

Details in [deployment](deployment.md). Current breakage in [known-issues](known-issues.md).
