import type { NextConfig } from "next";

// Sent on every page. The API sets its own equivalents in Django settings;
// these cover the web app, which holds the Clerk session and the destructive
// buttons (delete account, delete transaction, close reconciliation).
const securityHeaders = [
  // No site may frame the app, so its buttons can't be clickjacked.
  // X-Frame-Options for older browsers, frame-ancestors for current ones.
  { key: "X-Frame-Options", value: "DENY" },
  // Only directives that can't break Clerk or the inline theme script in
  // app/layout.tsx. A script-src/connect-src policy would also have to list
  // Clerk's hosts and use a nonce for that script; see the CSP guide in
  // node_modules/next/dist/docs/app/guides/content-security-policy.md.
  {
    key: "Content-Security-Policy",
    value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'",
  },
  { key: "X-Content-Type-Options", value: "nosniff" },
  // Full URLs (with query strings) stay on this origin.
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=(), payment=()" },
  // Browsers ignore this over plain HTTP, so local development is unaffected.
  // No includeSubDomains/preload: the app doesn't own its parent domain.
  { key: "Strict-Transport-Security", value: "max-age=31536000" },
];

const nextConfig: NextConfig = {
  output: "standalone",
  images: {
    // The app uses no next/image. Turning optimization off makes the
    // /_next/image endpoint answer 404, which removes it as an attack
    // surface: it has had SSRF and remote-code-execution advisories.
    unoptimized: true,
  },
  async headers() {
    return [{ source: "/:path*", headers: securityHeaders }];
  },
};

export default nextConfig;
