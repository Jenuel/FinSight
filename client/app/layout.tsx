import type { Metadata } from "next";
import { headers } from "next/headers";
import { Inter, Space_Grotesk, IBM_Plex_Mono } from "next/font/google";
import { ClerkProvider } from "@clerk/nextjs";
import { AppAuthProvider } from "@/lib/auth";
import "./globals.css";

const sansFont = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
  display: "swap",
  weight: ["400", "500", "600", "700"],
});

const headingFont = Space_Grotesk({
  variable: "--font-grotesk",
  subsets: ["latin"],
  display: "swap",
  weight: ["500", "600", "700"],
});

const monoFont = IBM_Plex_Mono({
  variable: "--font-plex-mono",
  subsets: ["latin"],
  display: "swap",
  weight: ["400", "500", "600"],
});

export const metadata: Metadata = {
  title: "FinSight",
  description: "Accounts, transfers, investments and net worth in one ledger, in PHP and every currency you hold.",
};

// Clerk is the login system for the Django API, so it is only mounted in API
// mode. Local demo mode runs without any Clerk keys. Same default ('local') as
// lib/services/data-service.ts.
const IS_API_MODE = process.env.NEXT_PUBLIC_DATA_SOURCE === "api";

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // The per-request CSP nonce from proxy.ts. Reading headers() renders every
  // page per request, which a nonce requires: a page built ahead of time
  // can't carry a nonce that's only made when the request arrives.
  const nonce = (await headers()).get('x-nonce') ?? undefined;

  const page = (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${sansFont.variable} ${headingFont.variable} ${monoFont.variable} h-full antialiased`}
    >
      <head>
        {/* Theme from localStorage['finsight-theme']. Defaults to light;
            a saved 'dark' preference wins. The CSP runs only scripts that
            carry the nonce, so this one must too. */}
        <script
          nonce={nonce}
          dangerouslySetInnerHTML={{
            __html: `
              try {
                if (localStorage.getItem('finsight-theme') === 'dark') {
                  document.documentElement.classList.add('dark');
                }
              } catch (_) {}
            `,
          }}
        />
      </head>
      {/* transition-colors duration-200: theme switch fade (docs/motion.md). */}
      <body className="min-h-full flex flex-col transition-colors duration-200">
        <AppAuthProvider>{children}</AppAuthProvider>
      </body>
    </html>
);
  // `dynamic` makes ClerkProvider render Clerk's script tags on the server
  // with the request's nonce (it reads x-nonce), so the CSP lets them run.
  return IS_API_MODE ? <ClerkProvider dynamic>{page}</ClerkProvider> : page;
}
