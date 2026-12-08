import type { Metadata, Viewport } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "Meeting Translator",
  description: "Real-time transcript and translation for online meetings, with a report at the end.",
};

export const viewport: Viewport = {
  colorScheme: "light dark",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header className="top-bar">
          <Link href="/" className="brand">
            Meeting Translator
          </Link>
          <span className="poc">POC</span>
        </header>
        <main className="page">{children}</main>
      </body>
    </html>
  );
}
