import type { Metadata } from "next";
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

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const page = (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${sansFont.variable} ${headingFont.variable} ${monoFont.variable} h-full antialiased`}
    >
      <head>
        {/* Same key and storage as frontend/. The redesign defaults to light;
            a saved 'dark' preference still wins. */}
        <script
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
      {/* transition-colors duration-200: carried over from frontend/ (theme switch fade). */}
      <body className="min-h-full flex flex-col transition-colors duration-200">
        <AppAuthProvider>{children}</AppAuthProvider>
      </body>
    </html>
);
  return IS_API_MODE ? <ClerkProvider>{page}</ClerkProvider> : page;
}
