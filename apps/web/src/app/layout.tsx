import type { Metadata, Viewport } from "next";
import { DM_Mono, Hanken_Grotesk, Instrument_Serif } from "next/font/google";
import type { ReactNode } from "react";
import { Providers } from "@/components/Providers";
import "./globals.css";

const display = Instrument_Serif({ subsets: ["latin"], weight: "400", style: ["normal", "italic"], variable: "--font-display-face", display: "swap" });
const text = Hanken_Grotesk({ subsets: ["latin", "vietnamese"], variable: "--font-text-face", display: "swap" });
const mono = DM_Mono({ subsets: ["latin"], weight: ["400", "500"], variable: "--font-mono-face", display: "swap" });

// Absolute links in previews (og:image and friends). APP_URL is the production address; locally, the dev server.
const siteUrl = (() => {
  try {
    return new URL(process.env.APP_URL || `http://localhost:${process.env.WEB_PORT || "4100"}`);
  } catch {
    return new URL("http://localhost:4100");
  }
})();

export const metadata: Metadata = {
  metadataBase: siteUrl,
  title: { default: "Trip Studio", template: "%s · Trip Studio" },
  description: "From one sentence to a trip you would actually book, in about five minutes.",
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Android: the on-screen keyboard resizes the page, so the composer stays above it.
  interactiveWidget: "resizes-content",
  themeColor: [
    { media: "(prefers-color-scheme: light)", color: "#f4efe5" },
    { media: "(prefers-color-scheme: dark)", color: "#121110" },
  ],
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${display.variable} ${text.variable} ${mono.variable}`}>
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
