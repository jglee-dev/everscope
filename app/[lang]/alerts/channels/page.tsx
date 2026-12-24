import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import FitPanel from "@/components/fit-panel";
import { currentAccount } from "@/lib/auth/current-user";
import { alertSearch, parseAlertParams } from "@/lib/alert-history";
import { CHANNEL_LIMIT, ENV_ID, ensureChannelTables, loadChannels, loadDeliveries, TEST_WAIT_SEC, usable, type Channel, type ChannelError } from "@/lib/alert-channels";
import { CHANNEL_TYPES } from "@/lib/alert-formats";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import { NoChannelNote } from "../off-note";
import { manageChannel } from "./actions";

type T = Dictionary["channels"];

export async function generateMetadata(): Promise<Metadata> {
  const { channels, common } = await getDictionary();
  return { title: `${channels.title} · ${common.appName}` };
}

const field = "rounded border border-black/15 bg-background px-2 py-1 placeholder:opacity-50 dark:border-white/20";
const button = "rounded border border-black/15 px-2 py-1 whitespace-nowrap hover:bg-black/5 dark:border-white/15 dark:hover:bg-white/10";
const primary = "rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90";

export default async function Page({ searchParams }: PageProps<"/[lang]/alerts/channels">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.channels;
  return (
    // PC screens (the `fit` variant): header, message and the add form on top, the channel table scrolls inside its panel.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then((sp) => {
          const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
          const error = one(sp.error) as ChannelError | undefined;
          const ok = (["saved", "deleted", "tested"] as const).find((k) => one(sp[k]) !== undefined);
          return (
            <>
              <div className="flex flex-col gap-1">
                {/* The alerts view (scope, range, rule) rides along so "back" restores it. */}
                <Link href={`/${locale}/alerts${alertSearch(parseAlertParams(sp))}`} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
                  {dict.alertsPage.back}
                </Link>
                <h1 className="text-xl font-semibold">{t.title}</h1>
                <p className="text-sm opacity-70">{t.note}</p>
              </div>
              {error && Object.hasOwn(t.errors, error) ? (
                <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
                  {t.errors[error].replace("{n}", String(CHANNEL_LIMIT)).replace("{s}", String(TEST_WAIT_SEC))}
                </p>
              ) : (
                ok && (
                  <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">
                    {t[ok].replace("{name}", () => one(sp[ok])?.slice(0, 100) || t.env)}
                  </p>
                )
              )}
            </>
          );
        })}
      </Suspense>
      <Suspense fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
        <Channels locale={locale} t={t} readOnly={dict.users.readOnly} />
      </Suspense>
    </div>
  );
}

async function Channels({ locale, t, readOnly }: { locale: Locale; t: T; readOnly: string }) {
  await ensureChannelTables();
  const [channels, deliveries, account] = await Promise.all([loadChannels(), loadDeliveries(), currentAccount()]);
  const admin = account?.role === "admin"; // manageChannel checks again: this only shapes the page
  const last = new Map(deliveries.map((d) => [d.id, d]));
  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium", hourCycle: "h23" });
  const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
  const td = "px-3 py-2 align-top";
  const hidden = (op: string, id?: string) => (
    <>
      <input type="hidden" name="locale" value={locale} />
      <input type="hidden" name="op" value={op} />
      {id && <input type="hidden" name="id" value={id} />}
    </>
  );
  const op = (name: "test" | "enable" | "disable", c: Channel, label: string) => (
    <form action={manageChannel}>
      {hidden(name, c.id)}
      <button type="submit" aria-label={`${label}: ${t[name]}`} className={button}>
        {t[name]}
      </button>
    </form>
  );
  // The current URL is never sent to the browser: editing shows an empty field.
  const fields = (c?: Channel) => {
    const label = (s: string) => (c ? `${c.name}: ${s}` : s); // several rows can be open at once
    return (
      <>
        <input name="name" required maxLength={100} autoComplete="off" defaultValue={c?.name} placeholder={t.name} aria-label={label(t.name)} className={`${field} w-40`} />
        <select name="type" defaultValue={c?.type} aria-label={label(t.type)} className={field}>
          {CHANNEL_TYPES.map((x) => (
            <option key={x} value={x}>
              {t.types[x]}
            </option>
          ))}
        </select>
        <input name="url" type="url" required={!c} maxLength={2000} autoComplete="off" placeholder={c ? t.keepUrl : "https://..."} aria-label={label(c ? t.keepUrl : t.url)} className={`${field} w-72`} />
      </>
    );
  };

  return (
    <>
      {admin ? (
        <form action={manageChannel} aria-label={t.addTitle} className="flex flex-wrap items-center gap-2 text-sm">
          {hidden("add")}
          <span className="font-medium">{t.addTitle}</span>
          {fields()}
          <button type="submit" className={primary}>
            {t.add}
          </button>
        </form>
      ) : (
        <p className="text-sm font-medium text-amber-700 dark:text-amber-400">{readOnly}</p>
      )}
      {!channels.some(usable) && <NoChannelNote>{t.none}</NoChannelNote>}
      <FitPanel className="fit:flex-1" label={admin ? undefined : t.title}>
        {channels.length === 0 ? (
          <p className="py-8 text-center text-sm opacity-60">{t.empty}</p>
        ) : (
          <div className="overflow-x-auto fit:overflow-visible">
            <table className="w-full text-sm">
              <thead className="bg-background fit:sticky fit:top-0 fit:z-10">
                <tr className="bg-black/5 dark:bg-white/5">
                  {[t.name, t.type, t.host, t.status, t.last, t.changed, ...(admin ? [t.actions] : [])].map((c) => (
                    <th key={c} className={th}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {channels.map((c) => {
                  const env = c.id === ENV_ID;
                  const name = env ? t.env : c.name;
                  const d = last.get(c.id);
                  return (
                    <tr key={c.id} className="border-t border-black/10 dark:border-white/10">
                      <th scope="row" className={`${td} min-w-40 text-left font-medium wrap-anywhere`}>
                        {name}
                        {env && <span className="block text-xs font-normal opacity-70">{t.envNote}</span>}
                      </th>
                      <td className={`${td} whitespace-nowrap`}>{t.types[c.type]}</td>
                      <td className={`${td} min-w-32 wrap-anywhere`}>
                        {c.url ? <span className="font-mono text-xs">{c.url.host}</span> : <span className="font-medium text-red-600 dark:text-red-400">{env ? t.envBad : t.reenter}</span>}
                      </td>
                      <td className={`${td} whitespace-nowrap ${!c.enabled ? "opacity-60" : c.url ? "" : "font-medium text-amber-700 dark:text-amber-400"}`}>
                        {!c.enabled ? t.disabled : c.url ? t.enabled : t.notSending}
                      </td>
                      <td className={`${td} wrap-anywhere`}>
                        {d ? (
                          <>
                            <span className={d.error ? "text-red-600 dark:text-red-400" : "text-emerald-700 dark:text-emerald-400"}>{d.error ? t.failed.replace("{error}", () => d.error) : t.ok}</span>
                            <span className="block text-xs whitespace-nowrap opacity-70">{abs.format(d.ts)}</span>
                          </>
                        ) : (
                          <span className="opacity-60">{t.never}</span>
                        )}
                      </td>
                      <td className={`${td} text-xs opacity-70`}>{!env && t.by.replace("{t}", abs.format(c.updated)).replace("{user}", c.updatedBy)}</td>
                      {admin && (
                        <td className={td}>
                          <div className="flex flex-wrap items-start gap-2">
                            {c.url && op("test", c, name)}
                            {!env && (
                              <>
                                {op(c.enabled ? "disable" : "enable", c, name)}
                                <details>
                                  <summary aria-label={`${name}: ${t.edit}`} className={`${button} cursor-pointer`}>
                                    {t.edit}
                                  </summary>
                                  <form action={manageChannel} className="flex flex-wrap items-center gap-2 pt-2">
                                    {hidden("save", c.id)}
                                    {fields(c)}
                                    <button type="submit" className={primary}>
                                      {t.save}
                                    </button>
                                  </form>
                                </details>
                                <details>
                                  <summary aria-label={`${name}: ${t.delete}`} className={`${button} cursor-pointer text-red-700 dark:text-red-400`}>
                                    {t.delete}
                                  </summary>
                                  <form action={manageChannel} className="flex flex-col items-start gap-1 pt-2">
                                    {hidden("delete", c.id)}
                                    <span>{t.confirmDelete}</span>
                                    <button type="submit" aria-label={`${name}: ${t.confirm}`} className={`${button} text-red-700 dark:text-red-400`}>
                                      {t.confirm}
                                    </button>
                                  </form>
                                </details>
                              </>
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
        )}
      </FitPanel>
    </>
  );
}
