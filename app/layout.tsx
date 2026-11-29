import type { Metadata } from "next";
import "./globals.css";
import { AnalyticsTracker } from "@/components/analytics-tracker";
import { SITE_ORIGIN } from "@/lib/seo";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_ORIGIN),
  title: "Harness Law — Your applicant workspace",
  description: "Bring your evidence, your story, and your application together in one thoughtful workspace.",
  // Only reviewed public product pages explicitly opt in to search indexing.
  robots: { index: false, follow: true },
  icons: {
    icon: [
      { url: "/favicon-16.png?v=puzzle-1", sizes: "16x16", type: "image/png" },
      { url: "/favicon-32.png?v=puzzle-1", sizes: "32x32", type: "image/png" },
      { url: "/favicon-192.png?v=puzzle-1", sizes: "192x192", type: "image/png" },
    ],
    shortcut: "/favicon.ico?v=puzzle-1",
    apple: "/apple-touch-icon.png?v=puzzle-1",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en">
      <head>
        <link rel="preload" href="/fonts/instrument-sans-latin-variable.woff2" as="font" type="font/woff2" crossOrigin="anonymous" />
      </head>
      <body className="antialiased">{children}<AnalyticsTracker /></body>
    </html>
  );
}
