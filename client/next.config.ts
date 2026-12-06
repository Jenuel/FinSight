import type { NextConfig } from "next";

// Sent on every page. The API sets its own equivalents in Django settings;
// these cover the web app, which holds the Clerk session and the destructive
// buttons (delete account, delete transaction, close reconciliation).
const securityHeaders = [
  // No site may frame the app, so its buttons can't be clickjacked.
  // X-Frame-Options for older browsers; current ones use the CSP's
  // frame-ancestors. The Content-Security-Policy itself is set per request in
  // proxy.ts, because it carries a fresh script nonce each time.
  { key: "X-Frame-Options", value: "DENY" },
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
