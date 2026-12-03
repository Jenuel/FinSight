# Known issues

What is broken, missing or inconsistent right now, each with where to look. This is the only place current gaps are tracked.
Read this before starting work, and update it when you fix or find something. Requirement IDs refer to [requirements](requirements.md).

## Broken
- **CI web-app job and npm audit run in a directory that doesn't exist.** `.github/workflows/ci.yml` sets `working-directory` and `cache-dependency-path` to a path other than `client/` for the web job and the `npm audit` step. Point them at `client/` (`client/package-lock.json`).
- **The web-app Docker image can't build.** The web service in `docker-compose.yml` and `docker-compose.prod.yml` uses a build context other than `./client`, and `client/` has no `Dockerfile` or `.dockerignore`. `client/next.config.ts` already sets `output: "standalone"`. Backend and `migrate` services work. See [deployment](deployment.md#docker-host-docker-composeprodyml).
- **Stale config comment.** `docker-compose.yml` (backend `command`) says migrating on start matches production and mentions a single-instance host that is no longer used. Production migrates in a release step.
- **Dev compose CORS:** `docker-compose.yml` allows only port 3000 in `CORS_ALLOWED_ORIGINS` and the default `CLERK_AUTHORIZED_PARTIES`; the client runs on 3001.

## Inconsistent
- **Reconciliation preview vs close.** `client/components/pages/reconcile-page.tsx` computes the expected balance up to the session's chosen `periodEnd` and excludes adjustments. The server's `ReconciliationSession.close()` (`backend/reconciliation/models.py`) resets `period_end` to **today** and also excludes `is_backdated` rows. When the period ends before today, the variance previewed (REC-04, REC-06) can differ from the one booked.
- **One open session.** The backend has no guard against several open sessions per account (REC-08). The reconcile page shows only the first open session across all accounts.
- **Server-written categories** (`Transfer`, `Fees`, `Investments`, `Dividends`, `Reconciliation Adjustment`) aren't in the client's `DEFAULT_CATEGORIES`; they fall back to their raw name and a grey colour (`client/lib/design.ts`).

## Missing
- **ACC-02:** no preset list of banks and e-wallets.
- **ACC-03:** `guessType()` (`client/lib/design.ts`) suggests a type from generic keywords ("wallet", "card", "loan"…) only; it doesn't recognise institutions.
- **Categories on the server:** none; categories are client-only (decision 1).
- **Paging:** the API has no pagination, and every mutation re-fetches all 8 lists (`client/lib/context.tsx`). The transaction list renders 10 at a time with "show more" but loads everything (LIST-10).
- **Trade editing** (INV-09, decision 9), automatic prices and FX rates (INV-11, FX-06), data import, password reset (AUTH-10).

## Unverified
- Real Clerk sign-in, sign-up and the 401 retry path have not been exercised end to end in a browser. The API layer was verified against the real backend with forced authentication.
- `npx next build --webpack` has not been run for `client/`.
- The dashboard's net worth change line and holdings breakdown hide load failures (`client/components/pages/dashboard-page.tsx`, `.catch(() => {})`). They are optional extras.
- Double-submit guarding (STATE-06): forms using `useAction` disable their submit while busy; not every button has been checked.

## Code cleanup
- `backend/reconciliation/serializers.py` `validate_account` still has an unauthenticated branch (`value.user is not None`) that can't be reached: `IsAuthenticated` is global and `Account.user` is required.

## Security follow-up
- `render.yaml` notes that the production database password was once stored in plaintext on a developer machine and should be rotated. Whether that was done can't be checked from the repo.

## Platform quirks (not bugs)
- Turbopack can't resolve `next/font/google` on Windows: use `--webpack` ([local-dev](local-dev.md#client)).
- A local `backend/.env` may point at a hosted database ([local-dev](local-dev.md#which-database)).
