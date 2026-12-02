import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { Geist, Geist_Mono } from "next/font/google";
import { locales } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import LocaleSwitcher from "./locale-switcher";
import ThemeSwitcher from "./theme-switcher";
import { themeScript } from "@/lib/theme";
import "../globals.css";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export async function generateMetadata(): Promise<Metadata> {
  const { common } = await getDictionary();
  return { title: common.appName, description: common.description };
}

// Cache Components requires at least one value per root param.
export function generateStaticParams() {
  return locales.map((lang) => ({ lang }));
}

export default async function RootLayout({ children }: LayoutProps<"/[lang]">) {
  const locale = await getLocale();
  const { common } = await getDictionary();
  return (
    <html
      lang={locale}
      className={`${geistSans.variable} ${geistMono.variable} h-full antialiased`}
      // The inline theme script sets data-theme before hydration.
      suppressHydrationWarning
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeScript }} />
      </head>
      <body className="min-h-full flex flex-col bg-background text-foreground font-sans">
        <header className="border-b border-black/10 dark:border-white/10 px-6 min-h-12 py-2 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
          <nav className="flex items-center gap-5 text-sm">
            <Link href={`/${locale}`} className="whitespace-nowrap font-semibold tracking-tight text-base">
              {common.appName}
            </Link>
            <Link href={`/${locale}`} className="whitespace-nowrap text-black/70 hover:text-foreground dark:text-white/70">
              {common.nav.dashboard}
            </Link>
            <Link href={`/${locale}/logs`} className="whitespace-nowrap text-black/70 hover:text-foreground dark:text-white/70">
              {common.nav.logs}
            </Link>
          </nav>
          <div className="flex items-center gap-2">
            <ThemeSwitcher label={common.theme} names={common.themeNames} />
            {/* useSearchParams needs a Suspense boundary under Cache Components */}
            <Suspense>
              <LocaleSwitcher locale={locale} label={common.language} names={common.localeNames} />
            </Suspense>
          </div>
        </header>
        <main className="flex-1 w-full max-w-7xl mx-auto px-6 py-6">{children}</main>
      </body>
    </html>
  );
}
