import type { Metadata } from "next";
import { Suspense } from "react";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import type { UserError } from "@/lib/auth/roles";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import { changePassword } from "./actions";

export async function generateMetadata(): Promise<Metadata> {
  const { users, common } = await getDictionary();
  return { title: `${users.account.title} · ${common.appName}` };
}

const field = "w-full rounded border border-black/15 bg-background px-2 py-1 dark:border-white/20";

/** Change your own password (every role). The form is static; only the ?saved= / ?error= message reads the request. */
export default async function Page({ searchParams }: PageProps<"/[lang]/account">) {
  const [locale, { users: t }] = await Promise.all([getLocale(), getDictionary()]);
  const a = t.account;
  const input = (name: string, label: string, autoComplete: string, min?: number) => (
    <label className="flex flex-col gap-1">
      <span>{label}</span>
      <input name={name} type="password" required minLength={min} autoComplete={autoComplete} className={field} />
    </label>
  );
  return (
    <div className="flex max-w-sm flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold">{a.title}</h1>
        <p className="text-sm opacity-70">{a.note}</p>
      </div>
      <Suspense fallback={null}>
        {searchParams.then((sp) => {
          const error = (Array.isArray(sp.error) ? sp.error[0] : sp.error) as UserError | undefined;
          if (error && Object.hasOwn(t.errors, error))
            return (
              <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
                {t.errors[error].replace("{n}", String(MIN_PASSWORD_LENGTH))}
              </p>
            );
          return sp.saved ? <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{a.saved}</p> : null;
        })}
      </Suspense>
      <form action={changePassword} className="flex flex-col gap-3 text-sm">
        <input type="hidden" name="locale" value={locale} />
        {input("current", a.current, "current-password")}
        {input("next", a.next, "new-password", MIN_PASSWORD_LENGTH)}
        {input("repeat", a.repeat, "new-password", MIN_PASSWORD_LENGTH)}
        <p className="text-xs opacity-60">{t.passwordHint.replace("{n}", String(MIN_PASSWORD_LENGTH))}</p>
        <button type="submit" className="self-start rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90">
          {a.submit}
        </button>
      </form>
    </div>
  );
}
