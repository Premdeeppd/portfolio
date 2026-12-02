import type { Metadata } from "next";
import { Outfit } from "next/font/google";
import "./globals.css";
import NavBar from "@/components/NavBar";
import Footer from "@/components/Footer";
import { Analytics } from "@vercel/analytics/react";
import { GoogleAnalytics } from "@next/third-parties/google";

const outfit = Outfit({
  subsets: ["latin"],
  weight: ["300", "400", "500", "600", "700", "800", "900"],
  variable: "--font-outfit",
});

// Every route inherits these. Nothing here may name one page's URL as canonical:
// a route that doesn't set its own would then tell search engines it's a copy of
// that page. Each page sets its own `alternates.canonical`.
export const metadata: Metadata = {
  metadataBase: new URL("https://www.premdeep.co.in"),
  title: "Prem - Portfolio, articles, and notes",
  description:
    "Product-Minded Engineer focused on building scalable and production-ready, AI applications with experience spanning both engineering and product management.",
  authors: [{ name: "Prem Deep" }],
  openGraph: {
    type: "website",
    url: "https://www.premdeep.co.in/",
    title: "Prem - Portfolio, articles, and notes",
    description:
      "Product-Minded Engineer focused on building scalable and production-ready, AI applications with experience spanning both engineering and product management.",
    images: [
      {
        url: "https://www.premdeep.co.in/og/home.png?v=2",
        width: 1200,
        height: 630,
        alt: "Prem - Portfolio, articles, and notes",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: "Prem - Portfolio, articles, and notes",
    description:
      "Product-Minded Engineer focused on building scalable and production-ready, AI applications with experience spanning both engineering and product management.",
    images: ["https://www.premdeep.co.in/og/home.png?v=2"],
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const gaId = process.env.NEXT_PUBLIC_GA_ID;
  const isProd = process.env.NODE_ENV === "production";

  return (
    <html lang="en" className={`${outfit.variable} h-full`}>
      <body className="min-h-full font-sans antialiased">
        <div className="App pt-0 sm:pt-4">
          <NavBar />
          <main className="min-h-[calc(100vh-80px)] pb-12">{children}</main>
          <Footer />
          <Analytics />
        </div>
      </body>
      {isProd && gaId && <GoogleAnalytics gaId={gaId} />}
    </html>
  );
}
