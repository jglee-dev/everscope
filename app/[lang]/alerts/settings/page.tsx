import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import FitPanel from "@/components/fit-panel";
import { query } from "@/lib/clickhouse";
import { currentAccount } from "@/lib/auth/current-user";
import { alertSearch, parseAlertParams } from "@/lib/alert-history";
import { ensureAlertTables, FOREVER, loadRuleRows, MUTES, servicesSeenSql, type RuleError, type RuleRow } from "@/lib/alert-rules";
import { DEFAULT_RULES } from "@/lib/alerts";
import { serviceSource } from "@/lib/rollups";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import OffNote from "../off-note";
import { saveAlertRule } from "./actions";

type T = Dictionary["alertsPage"];
// Rules with an on/off switch (slo_burn follows the mute only).
const TOGGLES = ["service_critical", "instance_down", "error_regressed", "anomaly"] as const;

export async function generateMetadata(): Promise<Metadata> {
  const { alertsPage, common } = await getDictionary();
  return { title: `${alertsPage.settingsTitle} · ${common.appName}` };
}

const input = "w-24 rounded border border-black/15 bg-background px-2 py-1 text-right tabular-nums placeholder:opacity-50 dark:border-white/20";

export default async function Page({ searchParams }: PageProps<"/[lang]/alerts/settings">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.alertsPage;
  return (
    // PC screens (the `fit` variant): header and notes on top, the rule table scrolls inside its panel.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.settingsTitle}</h1>}>
        {searchParams.then((sp) => {
          const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
          const saved = one(sp.saved)?.slice(0, 200);
          const error = one(sp.error) as RuleError | undefined;
          const service = one(sp.for)?.slice(0, 200);
          // The alerts view (scope, range, rule) rides along so "back" restores it; the table itself is not filtered.
          const search = alertSearch(parseAlertParams(sp));
          return (
            <>
              <div className="flex flex-col gap-1">
                <Link href={`/${locale}/alerts${search}`} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
                  {t.back}
                </Link>
                <h1 className="text-xl font-semibold">{t.settingsTitle}</h1>
                <p className="text-sm opacity-70">{t.settingsNote}</p>
              </div>
              <OffNote locale={locale} t={dict.channels} search={search} />
              {error && Object.hasOwn(t.errors, error) ? (
                <p role="alert" className="text-sm font-medium text-red-600 dark:text-red-400">
                  {service && `${service}: `}
                  {t.errors[error]}
                </p>
              ) : (
                saved && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-400">{t.saved.replace("{service}", saved)}</p>
              )}
            </>
          );
        })}
      </Suspense>
      <Suspense fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
        <RuleTable locale={locale} t={t} readOnly={dict.users.readOnly} />
      </Suspense>
    </div>
  );
}

async function RuleTable({ locale, t, readOnly }: { locale: Locale; t: T; readOnly: string }) {
  await ensureAlertTables();
  const [rows, seen, account] = await Promise.all([
    loadRuleRows(),
    serviceSource(86400).then((src) => query<{ service: string }>(servicesSeenSql(src))),
    currentAccount(),
  ]);
  const admin = account?.role === "admin"; // saveAlertRule checks again: this only shapes the form
  const byService = new Map(rows.map((r) => [r.service, r]));
  const services = [...new Set([...seen.map((s) => s.service), ...byService.keys()])].sort();
  if (!services.length) return <p className="py-8 text-center text-sm opacity-60">{t.noServices}</p>;

  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
  const muteText = (r?: RuleRow) =>
    !r?.muted ? t.notMuted : r.mutedUntil >= FOREVER ? t.mutedForever : t.mutedUntil.replace("{t}", abs.format(r.mutedUntil * 1000));
  const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
  const td = "px-3 py-2 align-middle";
  const on = (r: (typeof TOGGLES)[number]) => t.set.on.replace("{rule}", t.rules[r]);

  return (
    <FitPanel className="fit:flex-1" label={admin ? undefined : t.settingsTitle}>
      <p className="mb-2 text-xs opacity-60">{t.servicesNote}</p>
      {!admin && <p className="mb-2 text-sm font-medium text-amber-700 dark:text-amber-400">{readOnly}</p>}
      {/* Viewers: a disabled fieldset turns off every input inside, including the ones bound to a row's form. */}
      <fieldset disabled={!admin} className="min-w-0 overflow-x-auto fit:overflow-visible">
        <table className="w-full text-sm">
          <thead className="bg-background fit:sticky fit:top-0 fit:z-10">
            <tr className="bg-black/5 dark:bg-white/5">
              <th className={th}>{t.set.service}</th>
              <th className={th}>{t.set.errorPct}</th>
              <th className={th}>{t.set.p95}</th>
              <th className={th}>{t.set.minSample}</th>
              {TOGGLES.map((r) => (
                <th key={r} className={th}>
                  {on(r)}
                </th>
              ))}
              <th className={th}>{t.set.mute}</th>
              <th className={th}>{t.set.changed}</th>
              <th className={th}>
                <span className="sr-only">{t.set.save}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {services.map((service, i) => {
              const r = byService.get(service);
              const id = `rule-${i}`;
              // Inputs sit in table cells and join the row's <form> through the form attribute.
              const label = (what: string) => `${service}: ${what}`;
              return (
                <tr key={service} className="border-t border-black/10 dark:border-white/10">
                  <th scope="row" className={`${td} text-left font-medium wrap-anywhere`}>
                    {service}
                  </th>
                  <td className={td}>
                    <input form={id} name="errorPct" type="number" min={0.01} max={100} step="any" defaultValue={r?.errorPct ?? ""} placeholder={String(DEFAULT_RULES.errorPct)} aria-label={label(t.set.errorPct)} className={input} />
                  </td>
                  <td className={td}>
                    <input form={id} name="p95" type="number" min={1} max={600000} step="any" defaultValue={r?.p95 ?? ""} placeholder={String(DEFAULT_RULES.p95)} aria-label={label(t.set.p95)} className={input} />
                  </td>
                  <td className={td}>
                    <input form={id} name="minSample" type="number" min={1} max={100000} step={1} defaultValue={r?.minSample ?? ""} placeholder={String(DEFAULT_RULES.minSample)} aria-label={label(t.set.minSample)} className={input} />
                  </td>
                  <td className={td}>
                    <input form={id} name="serviceCritical" type="checkbox" defaultChecked={r?.serviceCritical ?? true} aria-label={label(on("service_critical"))} className="size-4" />
                  </td>
                  <td className={td}>
                    <input form={id} name="instanceDown" type="checkbox" defaultChecked={r?.instanceDown ?? true} aria-label={label(on("instance_down"))} className="size-4" />
                  </td>
                  <td className={td}>
                    <input form={id} name="errorRegressed" type="checkbox" defaultChecked={r?.errorRegressed ?? true} aria-label={label(on("error_regressed"))} className="size-4" />
                  </td>
                  <td className={td}>
                    <input form={id} name="anomaly" type="checkbox" defaultChecked={r?.anomaly ?? true} aria-label={label(on("anomaly"))} className="size-4" />
                  </td>
                  <td className={td}>
                    <div className="flex flex-col gap-1">
                      <span className="text-xs whitespace-nowrap opacity-70">{muteText(r)}</span>
                      <select form={id} name="mute" defaultValue="keep" aria-label={label(t.set.mute)} className="rounded border border-black/15 bg-background px-1 py-1 dark:border-white/20">
                        {MUTES.map((m) => (
                          <option key={m} value={m}>
                            {t.mutes[m]}
                          </option>
                        ))}
                      </select>
                    </div>
                  </td>
                  <td className={`${td} text-xs whitespace-nowrap opacity-70`}>
                    {r && t.by.replace("{t}", abs.format(r.updated)).replace("{user}", r.updatedBy)}
                  </td>
                  <td className={td}>
                    {admin && (
                      <form id={id} action={saveAlertRule}>
                        <input type="hidden" name="locale" value={locale} />
                        <input type="hidden" name="service" value={service} />
                        <button type="submit" className="rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90">
                          {t.set.save}
                        </button>
                      </form>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </fieldset>
    </FitPanel>
  );
}
