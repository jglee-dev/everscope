import type { Metadata } from "next";
import { Suspense } from "react";
import FitPanel from "@/components/fit-panel";
import { currentAccount } from "@/lib/auth/current-user";
import { MIN_PASSWORD_LENGTH } from "@/lib/auth/password";
import { ROLES, type UserError } from "@/lib/auth/roles";
import { listUsers, whenReady } from "@/lib/auth/users";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import { manageUser } from "./actions";

type T = Dictionary["users"];

export async function generateMetadata(): Promise<Metadata> {
  const { users, common } = await getDictionary();
  return { title: `${users.title} · ${common.appName}` };
}

const field = "rounded border border-black/15 bg-background px-2 py-1 placeholder:opacity-50 dark:border-white/20";
const button = "rounded border border-black/15 px-2 py-1 whitespace-nowrap hover:bg-black/5 dark:border-white/15 dark:hover:bg-white/10";
const primary = "rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90";

export default async function Page({ searchParams }: PageProps<"/[lang]/settings/users">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.users;
  return (
    // PC screens (the `fit` variant): header, message and the add form on top, the user table scrolls inside its panel.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then((sp) => {
          const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
          const saved = one(sp.saved)?.slice(0, 64);
          const error = one(sp.error) as UserError | undefined;
          const who = one(sp.for)?.slice(0, 64);
          return (
            <>
              <div className="flex flex-col gap-1">
                <h1 className="text-xl font-semibold">{t.title}</h1>
                <p className="text-sm opacity-70">{t.note}</p>
              </div>
              {error && Object.hasOwn(t.errors, error) ? (
                <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
                  {who && `${who}: `}
                  {t.errors[error].replace("{n}", String(MIN_PASSWORD_LENGTH))}
                </p>
              ) : (
                saved && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{t.saved.replace("{user}", saved)}</p>
              )}
            </>
          );
        })}
      </Suspense>
      <Suspense fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
        <Users locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

async function Users({ locale, t }: { locale: Locale; t: T }) {
  await whenReady();
  const [rows, me] = await Promise.all([listUsers(), currentAccount()]);
  const admin = me?.role === "admin"; // manageUser checks again: this only shapes the page
  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
  const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
  const td = "px-3 py-2 align-middle";
  // Every form posts to the same action: which change, for whom, and where to come back to.
  const hidden = (op: string, username?: string) => (
    <>
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="op" value={op} />
      {username && <input type="hidden" name="username" value={username} />}
    </>
  );
  const password = (placeholder: string, label = placeholder) => (
    <input name="password" type="password" required minLength={MIN_PASSWORD_LENGTH} autoComplete="new-password" placeholder={placeholder} aria-label={label} title={t.passwordHint.replace("{n}", String(MIN_PASSWORD_LENGTH))} className={`${field} w-36`} />
  );
  const roleSelect = (value: string, label: string) => (
    <select name="role" defaultValue={value} aria-label={label} className={field}>
      {ROLES.map((r) => (
        <option key={r} value={r}>
          {t.roles[r]}
        </option>
      ))}
    </select>
  );

  return (
    <>
      {admin ? (
        <form action={manageUser} aria-label={t.addTitle} className="flex flex-wrap items-center gap-2 text-sm">
          {hidden("add")}
          <span className="font-medium">{t.addTitle}</span>
          <input name="username" required autoComplete="off" placeholder={t.username} aria-label={t.username} title={t.usernameHint} className={`${field} w-40`} />
          {password(t.password)}
          {roleSelect("viewer", t.role)}
          <button type="submit" className={primary}>
            {t.add}
          </button>
        </form>
      ) : (
        <p className="text-sm font-medium text-amber-700 dark:text-amber-400">{t.readOnly}</p>
      )}
      <FitPanel className="fit:flex-1" label={admin ? undefined : t.title}>
        <div className="overflow-x-auto fit:overflow-visible">
          <table className="w-full text-sm">
            <thead className="bg-background fit:sticky fit:top-0 fit:z-10">
              <tr className="bg-black/5 dark:bg-white/5">
                <th className={th}>{t.username}</th>
                <th className={th}>{t.role}</th>
                <th className={th}>{t.status}</th>
                <th className={th}>{t.created}</th>
                <th className={th}>{t.changed}</th>
                {admin && <th className={th}>{t.actions}</th>}
              </tr>
            </thead>
            <tbody>
              {rows.map((u) => {
                const self = u.username === me?.username;
                const label = (what: string) => `${u.username}: ${what}`;
                const dim = u.disabled ? "opacity-60" : ""; // data cells only: the actions stay full strength
                return (
                  <tr key={u.username} className="border-t border-black/10 dark:border-white/10">
                    <th scope="row" className={`${td} text-left font-medium wrap-anywhere ${dim}`}>
                      {u.username} {self && <span className="font-normal opacity-60">{t.you}</span>}
                    </th>
                    <td className={`${td} ${dim}`}>{t.roles[u.role] ?? u.role}</td>
                    <td className={`${td} ${dim}`}>{u.disabled ? t.disabled : t.enabled}</td>
                    <td className={`${td} text-xs whitespace-nowrap ${u.disabled ? "opacity-40" : "opacity-70"}`}>{abs.format(u.created)}</td>
                    <td className={`${td} text-xs whitespace-nowrap ${u.disabled ? "opacity-40" : "opacity-70"}`}>{abs.format(u.changed)}</td>
                    {admin && (
                      <td className={td}>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                          {/* Own role and enabled state are not offered (the action refuses them too). */}
                          {!self && (
                            <form action={manageUser} className="flex items-center gap-1">
                              {hidden("role", u.username)}
                              {roleSelect(u.role, label(t.role))}
                              <button type="submit" className={button}>
                                {t.setRole}
                              </button>
                            </form>
                          )}
                          <form action={manageUser} className="flex items-center gap-1">
                            {hidden("password", u.username)}
                            {password(t.newPassword, label(t.newPassword))}
                            <button type="submit" className={button}>
                              {t.resetPassword}
                            </button>
                          </form>
                          {!self && (
                            <form action={manageUser}>
                              {hidden("disabled", u.username)}
                              <input type="hidden" name="disabled" value={u.disabled ? "0" : "1"} />
                              <button type="submit" className={button}>
                                {u.disabled ? t.enable : t.disable}
                              </button>
                            </form>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </FitPanel>
    </>
  );
}
