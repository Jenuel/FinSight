# Auth

How sign-in works across the client (Clerk, local and guest modes) and the backend (JWT verification, user mapping).
Read this before touching sign-in screens, `client/lib/auth.tsx`, `client/proxy.ts` or `backend/accounts/authentication.py`.

## Modes
| Mode | When | Sign-in | Data |
|---|---|---|---|
| API | `NEXT_PUBLIC_DATA_SOURCE=api` | Clerk email + password; sign-up confirms a 6-digit emailed code; "Forgot password?" resets it with an emailed code | Django API |
| Local | `NEXT_PUBLIC_DATA_SOURCE` unset or `local` | one-click demo, no credentials | `localStorage` |
| Guest | "Try the demo" in an API build | no Clerk; `demo@finsight.com` | `localStorage`, never the API |

Login gating lives in `client/app/page.tsx`: Clerk's signed-in state in API mode, `localStorage` flags (`finsight-logged-in`, `finsight-user-email`, `finsight-guest-mode`) in local and guest modes. Sign-out clears the flags and ends the Clerk session if there is one.

## Client
- `client/lib/auth.tsx` is the **only** module that calls Clerk hooks. Everything else uses `useAppAuth()`, which returns `{ isLoaded, isSignedIn, email, getToken, signOut, signIn, signUp }`. In local mode it returns a no-auth stand-in, so local builds need no Clerk keys.
- `client/app/layout.tsx` mounts `<ClerkProvider dynamic>` only in API mode. `client/proxy.ts` (Next 16's middleware file) runs `clerkMiddleware()` only in API mode with a publishable key; without the secret key it would throw on every request.
- `proxy.ts` also sets the Content-Security-Policy with a fresh nonce per request: Clerk builds it in API mode (`contentSecurityPolicy: { strict: true }`, plus the API origin in `connect-src`), and `localProxy` builds an equivalent one without Clerk hosts in local mode. Only scripts carrying the nonce run, plus the scripts they load (`'strict-dynamic'`). Next.js puts the nonce on its own scripts, `layout.tsx` on the inline theme script, and `dynamic` makes `ClerkProvider` put it on Clerk's. Every page therefore renders per request. A new inline `<script>` needs `nonce={nonce}` from `headers().get('x-nonce')` or it won't run; a new third-party origin the browser calls needs adding to `connect-src` in `proxy.ts`.
- `getToken(options?: { skipCache?: boolean })` (`TokenGetter` in `client/lib/services/data-service.ts`) returns Clerk's cached session token; `skipCache: true` forces a fresh one.
- Sign-in and sign-up screens: `client/components/pages/auth-page.tsx`.
- Password reset (AUTH-10), `ResetPassword` in the same file, uses Clerk's email-code flow: `signIn.create({ identifier })`, then `signIn.resetPasswordEmailCode.sendCode()`, then `verifyCode({ code })` (the status becomes `needs_new_password`), then `submitPassword({ password, signOutOfOtherSessions: true })` and `finalize()`. A rejected password can be retried without a new code. If Clerk wants another step after the reset (a second factor), the page returns to sign-in with a note. Requires the email-code reset to be enabled in the Clerk dashboard. Not yet exercised against a real Clerk instance.

### 401 handling
`ApiService.request()` retries a 401 once with a fresh token. Clerk tokens are short-lived and cached, so the first 401 is usually an expiry in flight; the backend rejects a bad token before running the view, so repeating a POST is safe. A second 401 (or no token at all) throws `ApiError('auth')`. On the first load that shows "Please sign in again" with a button that signs out (`client/app/page.tsx`, `MainContent`). See [client](client.md#loading-and-error-states).

## Backend
- `ClerkJWTAuthentication` (`backend/accounts/authentication.py`) reads `Authorization: Bearer <token>`:
  1. fetches the signing key from `CLERK_JWKS_URL` (cached `PyJWKClient`, 1 h; an unknown `kid` refetches at most once a minute; tokens over 4,096 characters are rejected first)
  2. verifies RS256 signature, `exp` and `sub`; `iss` when `CLERK_ISSUER` is set
  3. checks `azp` against `CLERK_AUTHORIZED_PARTIES` when that is set; a token without `azp` fails
  - any failure is a 401 saying only `Invalid token.` (or `Token has expired.`); the reason goes to the server log
  4. gets or creates a Django `User` with `username = sub`, syncing the email claim
- No `Authorization` header → no user → 401 from the global `IsAuthenticated` (the class sets `WWW-Authenticate: Bearer realm="api"` so DRF doesn't downgrade to 403).
- `CLERK_JWKS_URL` is required when `DEBUG=False`; settings refuse to boot without it.
- Ownership is enforced per query (`request.user` scoping), not by auth. See [backend](backend.md#conventions).

## Env vars
| Var | Side | Purpose |
|---|---|---|
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY` | client (public) | required in API mode |
| `CLERK_SECRET_KEY` | client server-side | used by `clerkMiddleware()` |
| `CLERK_JWKS_URL` | backend | key set for verification |
| `CLERK_ISSUER` | backend | enables `iss` check; required when `DEBUG=False` |
| `CLERK_AUTHORIZED_PARTIES` | backend | allowed `azp` origins: must include the web app's origin (e.g. `http://localhost:3001`); required when `DEBUG=False` |
