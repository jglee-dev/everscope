import type { Metadata } from "next";
import { Suspense } from "react";
import { LogoIcon } from "@/components/icons";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import LocaleSwitcher, { Picker as LocalePicker } from "@/app/[lang]/locale-switcher";
import ThemeSwitcher from "@/app/[lang]/theme-switcher";
import LoginForm from "./login-form";

export async function generateMetadata(): Promise<Metadata> {
  const { auth, common } = await getDictionary();
  return { title: `${auth.title} · ${common.appName}`, robots: { index: false } };
}

export default async function LoginPage({ searchParams }: PageProps<"/[lang]/login">) {
  const [locale, { auth, common }] = await Promise.all([getLocale(), getDictionary()]);
  return (
    <div className="flex min-h-screen flex-col">
      <div className="flex items-center justify-end gap-3 px-4 py-3">
        <ThemeSwitcher label={common.theme} names={common.themeNames} />
        <Suspense fallback={<LocalePicker locale={locale} label={common.language} names={common.localeNames} />}>
          <LocaleSwitcher locale={locale} label={common.language} names={common.localeNames} />
        </Suspense>
      </div>
      <main className="flex flex-1 items-center justify-center px-4 pb-24">
        <div className="w-full max-w-sm rounded-lg border border-black/10 p-6 dark:border-white/10">
          <div className="mb-6 space-y-1">
            <p className="flex items-center gap-2 text-base font-semibold tracking-tight">
              <LogoIcon className="size-5 text-blue-600 dark:text-blue-400" />
              {common.appName}
            </p>
            <h1 className="text-xl font-semibold">{auth.title}</h1>
            <p className="text-sm text-black/60 dark:text-white/60">{auth.subtitle}</p>
          </div>
          {/* ?next= is request data under Cache Components; rendering the form on the server keeps it working without JS. */}
          <Suspense fallback={<div className="h-64" />}>
            {searchParams.then(({ next }) => (
              <LoginForm locale={locale} next={typeof next === "string" ? next : ""} t={auth} />
            ))}
          </Suspense>
        </div>
      </main>
    </div>
  );
}
