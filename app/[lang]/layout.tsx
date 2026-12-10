import type { Metadata } from "next";
import { Suspense } from "react";
import { Geist, Geist_Mono } from "next/font/google";
import { locales } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import LocaleSwitcher, { Picker as LocalePicker } from "./locale-switcher";
import ThemeSwitcher from "./theme-switcher";
import UserMenu, { UserMenuView } from "./user-menu";
import Shell from "./_shell/shell";
import NavLinks, { NavList } from "./_shell/nav-links";
import ScopeSelector, { ScopeSkeleton } from "./_shell/scope-selector";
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
  const { common, auth } = await getDictionary();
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
      <body className="min-h-full bg-background text-foreground font-sans">
        <Shell
          locale={locale}
          appName={common.appName}
          t={common.nav}
          // usePathname/useSearchParams need a Suspense boundary under Cache Components.
          nav={
            <Suspense fallback={<NavList locale={locale} t={common.nav} />}>
              <NavLinks locale={locale} t={common.nav} />
            </Suspense>
          }
          header={
            <>
              <Suspense fallback={<ScopeSkeleton />}>
                <ScopeSelector t={common.scope} />
              </Suspense>
              <div className="ml-auto flex items-center gap-3">
                <ThemeSwitcher label={common.theme} names={common.themeNames} />
                <Suspense fallback={<LocalePicker locale={locale} label={common.language} names={common.localeNames} />}>
                  <LocaleSwitcher locale={locale} label={common.language} names={common.localeNames} />
                </Suspense>
                <Suspense fallback={<UserMenuView locale={locale} t={auth} account={null} />}>
                  <UserMenu locale={locale} t={auth} />
                </Suspense>
              </div>
            </>
          }
        >
          {children}
        </Shell>
      </body>
    </html>
  );
}
