import { clerkMiddleware } from '@clerk/nextjs/server';
import { NextResponse, type NextRequest } from 'next/server';

// Next 16 renamed the `middleware` file convention to `proxy`; the exported
// function must be the default export or named `proxy`.
//
// Two jobs run here, on every page request:
//
// 1. Clerk (API mode only), so the session is verified at the network
//    boundary and server-side auth context exists before any route renders.
//    Local demo mode has no logins, so Clerk is skipped there even if keys
//    happen to be set (clerkMiddleware() with only the publishable key throws
//    "Missing secretKey" on every request). In API mode a missing key is a
//    real misconfiguration and ClerkProvider in layout.tsx fails loudly on it.
//
// 2. A Content-Security-Policy with a fresh nonce per request. Only scripts
//    carrying the nonce run, plus scripts those load ('strict-dynamic'), so
//    an injected <script> or inline handler does nothing. This matters here
//    because the page holds a Clerk session that can mint tokens for the
//    user's whole financial record. Next.js reads the nonce from the request's
//    CSP header and puts it on its own scripts; app/layout.tsx puts it on the
//    inline theme script; <ClerkProvider dynamic> puts it on Clerk's.
//    (node_modules/next/dist/docs/app/guides/content-security-policy.md)
const isClerkEnabled =
  process.env.NEXT_PUBLIC_DATA_SOURCE === 'api' && Boolean(process.env.NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY);

const isDev = process.env.NODE_ENV === 'development';

/** The origin of the Django API, which the browser calls directly. */
function apiOrigin(): string | null {
  try {
    return new URL(process.env.NEXT_PUBLIC_API_URL || 'http://127.0.0.1:8000/api').origin;
  } catch {
    return null;
  }
}

// Directives the app needs in either mode. Inline `style={{…}}` attributes
// are used throughout the UI, hence 'unsafe-inline' for styles only; it never
// applies to scripts.
const APP_DIRECTIVES: Record<string, string[]> = {
  'frame-ancestors': ["'none'"],
  'object-src': ["'none'"],
  'base-uri': ["'self'"],
  'form-action': ["'self'"],
  'img-src': ["'self'", 'data:', 'blob:'],
  'style-src': ["'self'", "'unsafe-inline'"],
};

/**
 * API mode: Clerk builds the policy, because it knows its own hosts (the
 * Frontend API from the publishable key, the captcha frame, image CDN,
 * telemetry). `strict` adds the nonce and 'strict-dynamic' to script-src,
 * which makes the host allow-list and 'unsafe-inline' in it inert.
 */
function clerkProxy() {
  const origin = apiOrigin();
  return clerkMiddleware({
    contentSecurityPolicy: {
      strict: true,
      directives: {
        ...APP_DIRECTIVES,
        'connect-src': origin ? ["'self'", origin] : ["'self'"],
      },
    },
  });
}

/** Local demo mode: no Clerk and no API, so nothing but this origin. */
function localProxy(request: NextRequest) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
  const directives: Record<string, string[]> = {
    'default-src': ["'self'"],
    // 'unsafe-eval' in development only: React uses eval there to rebuild
    // server error stacks. Production React and Next.js don't use eval.
    'script-src': ["'self'", `'nonce-${nonce}'`, "'strict-dynamic'", ...(isDev ? ["'unsafe-eval'"] : [])],
    'connect-src': ["'self'"],
    ...APP_DIRECTIVES,
  };
  const policy = Object.entries(directives)
    .map(([name, values]) => `${name} ${values.join(' ')}`)
    .join('; ');

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', policy);
  return response;
}

export default isClerkEnabled ? clerkProxy() : localProxy;

export const config = {
  matcher: [
    // Everything except Next internals and static assets, unless a search param
    // is present (so server-rendered data requests still pass through Clerk).
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for API routes.
    '/(api|trpc)(.*)',
  ],
};
