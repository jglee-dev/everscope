import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel from "@/components/fit-panel";
import { query } from "@/lib/clickhouse";
import { currentAccount } from "@/lib/auth/current-user";
import { servicesSeenSql } from "@/lib/alert-rules";
import { serviceSource } from "@/lib/rollups";
import { parseScope } from "@/lib/scope";
import { ensureSloTable, loadSlos, sloSummary, statsSql, type SloStats } from "@/lib/slo";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import { FormMessage, link, objective, SloForm, STATUS_CLASS, type T } from "./ui";

export async function generateMetadata(): Promise<Metadata> {
  const { slo, common } = await getDictionary();
  return { title: `${slo.title} · ${common.appName}` };
}

export default async function Page({ searchParams }: PageProps<"/[lang]/slo">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.slo;
  const base = `/${locale}/slo`;
  return (
    // PC screens (the `fit` variant): header, scope and the admin form on top, the SLO table scrolls inside its panel.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <AutoRefresh seconds={60} />
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then((sp) => {
          // SLOs are per service (instances do not apply), so only ?service scopes the list.
          const { service, instances } = parseScope(sp);
          return (
            <>
              <div className="flex flex-col gap-1">
                <h1 className="text-xl font-semibold">{t.title}</h1>
                <p className="text-sm opacity-70">{t.note}</p>
              </div>
              <p className="flex flex-wrap items-center gap-1.5 text-xs">
                <span className="opacity-70">{t.scope}:</span>
                {service ? (
                  <>
                    <span className="rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 font-medium dark:border-sky-700 dark:bg-sky-950/40">{service}</span>
                    <Link href={base} className={link}>
                      {t.clearScope}
                    </Link>
                  </>
                ) : (
                  <span>{t.allServices}</span>
                )}
                {instances.length > 0 && <span className="opacity-70">· {t.noInstances}</span>}
              </p>
              <FormMessage sp={sp} t={t} />
              <Suspense key={service ?? ""} fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <SloTable service={service} locale={locale} t={t} readOnly={dict.users.readOnly} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

async function SloTable({ service, locale, t, readOnly }: { service?: string; locale: Locale; t: T; readOnly: string }) {
  await ensureSloTable();
  const [slos, account] = await Promise.all([loadSlos({ service }), currentAccount()]);
  const admin = account?.role === "admin"; // saveSlo checks again: this only shapes the page
  const s = statsSql(Math.max(...slos.map((x) => x.windowDays)) * 86400, { service }); // the longest window in scope
  const [stats, seen] = await Promise.all([
    slos.length ? query<SloStats>(s.sql, s.params) : [],
    admin ? serviceSource(86400).then((src) => query<{ service: string }>(servicesSeenSql(src))) : [],
  ]);
  const by = new Map(stats.map((x) => [x.id, x]));
  const rows = slos.map((slo) => ({ slo, ...sloSummary(slo, by.get(slo.id)) })).sort((a, z) => a.budget.remaining - z.budget.remaining);

  const int = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 3 });
  const pct1 = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const x1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
  const td = "px-3 py-2 align-top";
  const num = `${td} text-right tabular-nums whitespace-nowrap`;

  return (
    <>
      {admin ? (
        <details className="rounded-lg border border-black/10 px-3 py-2 dark:border-white/10">
          <summary className="cursor-pointer text-sm font-medium">{t.add}</summary>
          <div className="pt-2">
            <SloForm locale={locale} t={t} services={seen.map((x) => x.service)} service={service} />
          </div>
        </details>
      ) : (
        <p className="text-sm font-medium text-amber-700 dark:text-amber-400">{readOnly}</p>
      )}
      <FitPanel className="fit:flex-1">
        {rows.length === 0 ? (
          <p className="py-8 text-center text-sm opacity-60">{t.empty}</p>
        ) : (
          <div className="overflow-x-auto fit:overflow-visible">
            <table className="w-full text-sm">
              <thead className="bg-background fit:sticky fit:top-0 fit:z-10">
                <tr className="bg-black/5 dark:bg-white/5">
                  <th className={th}>{t.cols.name}</th>
                  <th className={th}>{t.cols.scope}</th>
                  <th className={th}>{t.cols.objective}</th>
                  <th className={`${th} text-right`}>{t.cols.current}</th>
                  <th className={`${th} text-right`}>{t.cols.budget}</th>
                  <th className={`${th} text-right`}>{t.cols.burn1h}</th>
                  <th className={`${th} text-right`}>{t.cols.burn6h}</th>
                  <th className={th}>{t.cols.status}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ slo, budget: b, burn1h, burn6h, status }) => (
                  <tr key={slo.id} className="border-t border-black/10 dark:border-white/10">
                    <th scope="row" className={`${td} text-left font-medium wrap-anywhere`}>
                      <Link href={`/${locale}/slo/${slo.id}?${new URLSearchParams({ service: slo.service })}`} className={link}>
                        {slo.name}
                      </Link>
                    </th>
                    <td className={`${td} wrap-anywhere`}>
                      {slo.service}
                      <span className="block font-mono text-xs opacity-70">{slo.endpoint || t.allEndpoints}</span>
                    </td>
                    <td className={td}>
                      {objective(slo, t)}
                      <span className="block text-xs opacity-70">{t.windows[slo.windowDays]}</span>
                    </td>
                    <td className={num}>{b.sli === null ? <span className="opacity-60">{t.noTraffic}</span> : pct.format(b.sli)}</td>
                    <td className={num}>
                      {pct1.format(b.remaining)}
                      <span className="block text-xs opacity-70">
                        {t.budgetText.replace("{left}", int.format(b.left)).replace("{allowed}", int.format(b.allowed)).replaceAll("{unit}", t.units[slo.sli])}
                      </span>
                    </td>
                    <td className={num}>{x1.format(burn1h)}×</td>
                    <td className={num}>{x1.format(burn6h)}×</td>
                    <td className={td}>
                      <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_CLASS[status]}`}>{t.status[status]}</span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <p className="mt-2 text-xs opacity-60">
          {t.latencyNote} {t.rollupNote}
        </p>
      </FitPanel>
    </>
  );
}
