import { Geist, Geist_Mono } from "next/font/google";
import { locales } from "@/i18n/config";
import { getLocale } from "@/i18n/dictionary";
import { themeScript } from "@/lib/theme";
import "../../globals.css";

// A separate root layout: the login page gets no app shell (sidebar, scope selector and its ClickHouse query).
const geistSans = Geist({ variable: "--font-geist-sans", subsets: ["latin"] });
const geistMono = Geist_Mono({ variable: "--font-geist-mono", subsets: ["latin"] });

export function generateStaticParams() {
  return locales.map((lang) => ({ lang }));
}

export default async function AuthLayout({ children }: LayoutProps<"/[lang]">) {
  const locale = await getLocale();
  return (
    <html lang={locale} className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full bg-background text-foreground font-sans">{children}</body>
    </html>
  );
}
