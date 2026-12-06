# Known issues

What is broken, missing or inconsistent right now, each with where to look. This is the only place current gaps are tracked.
Read this before starting work, and update it when you fix or find something. Requirement IDs refer to [requirements](requirements.md).

## Broken
Nothing known.

## Inconsistent
- **Search matches stored category names, not labels.** The transaction search (`search` on `GET /api/transactions/`, and the same filter in `client/lib/services/local-storage-service.ts`) compares against the stored category (`subscription`, `Reconciliation Adjustment`), not the label the list shows (`Subscriptions`, `Adjustment`). The category filter is exact and unaffected.

## Missing
- **Full history still loads once.** The transaction list pages from the server (LIST-10), but `fetchState()` still loads every transaction, because the dashboard, analytics, reconciliation, ledger modals and export compute over the whole history (`client/lib/context.tsx`). Paging those would need server-side aggregates.

## Deferred (decided out of scope, decision 7)
- Automatic prices and FX rates (INV-11, FX-06): both stay hand-typed.
- Data import: no requirement yet. Export (EXP-01) exists.

## Unverified
- Real Clerk sign-in, sign-up, password reset (AUTH-10) and the 401 retry path have not been exercised end to end in a browser. The reset flow is written against `@clerk/nextjs` 7.10 `SignInFuture` types (`resetPasswordEmailCode`) and needs the email-code reset enabled in the Clerk dashboard. The API layer was verified against the real backend with forced authentication.
- The Docker images (`client/Dockerfile`, both Compose files) have not been built or run. `npx next build --webpack` passes for `client/`, and the image builds the same app with `npm run build`.

## Security follow-up
- The first commit (`83b8a1c`) hard-coded a `django-insecure-` Django `SECRET_KEY`, and the remote `frontend` branch still has it, with DEBUG, `ALLOWED_HOSTS=*` and open CORS as defaults. Confirm that no running environment uses that key, and delete or update the `frontend` branch so it can't be deployed.
- `render.yaml` notes that the production database password was once stored in plaintext on a developer machine and should be rotated. Whether that was done can't be checked from the repo.

## Platform quirks (not bugs)
- Turbopack can't resolve `next/font/google` on Windows: use `--webpack` ([local-dev](local-dev.md#client)).
- A local `backend/.env` may point at a hosted database ([local-dev](local-dev.md#which-database)).
