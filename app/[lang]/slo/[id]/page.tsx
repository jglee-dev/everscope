import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel from "@/components/fit-panel";
import { query } from "@/lib/clickhouse";
import { currentAccount } from "@/lib/auth/current-user";
import { endpointSearch, parseEndpointParams } from "@/lib/endpoints";
import { burndown, burndownSql, ensureSloTable, loadSlos, perDay, SLO_ID, sloSummary, statsSql, type SloStats } from "@/lib/slo";
import { parseTraceParams, traceSearch } from "@/lib/traces";
import { parseScope } from "@/lib/scope";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import LineChart from "../../services/[service]/_charts/line-chart";
import { deleteSlo } from "../actions";
import { FormMessage, link, objective, SloForm, STATUS_CLASS, type T } from "../ui";
import { nowSeconds } from "@/lib/clock";

export async function generateMetadata(): Promise<Metadata> {
  const { slo, common } = await getDictionary();
  return { title: `${slo.detailTitle} · ${common.appName}` };
}

// The list's ?service scope, carried back to it.
const scopedQuery = (sp: Record<string, string | string[] | undefined>) => {
  const { service } = parseScope(sp);
  return service ? `?${new URLSearchParams({ service })}` : "";
};

export default async function Page({ params, searchParams }: PageProps<"/[lang]/slo/[id]">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.slo;
  return (
    // PC screens (the `fit` variant, >= 1280x760) get a one-screen grid with no page scroll:
    //   title | SLO summary + KPIs | burndown chart, SLI per day | edit form (admins)
    // Smaller screens stack the same sections in DOM order and scroll as a normal page.
    <div data-fit-screen className="grid grid-cols-1 gap-4 fit:h-full fit:grid-cols-12 fit:grid-rows-[auto_auto_minmax(0,1fr)_auto] fit:gap-3">
      <AutoRefresh seconds={60} />
      <Suspense fallback={<h1 className="text-xl font-semibold fit:col-span-12">{t.detailTitle}</h1>}>
        {Promise.all([params, searchParams]).then(([{ id }, sp]) => (
          <>
            <div className="flex flex-col gap-1 fit:col-span-12 fit:row-start-1">
              <div className="flex flex-wrap items-baseline gap-x-3">
                <h1 className="text-xl font-semibold">{t.detailTitle}</h1>
                <Link href={`/${locale}/slo${scopedQuery(sp)}`} className={`text-sm ${link}`}>
                  {t.back}
                </Link>
              </div>
              <FormMessage sp={sp} t={t} />
            </div>
            <Suspense fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 fit:col-span-12 fit:row-start-2 dark:bg-white/10" />}>
              <Detail id={id} locale={locale} t={t} readOnly={dict.users.readOnly} />
            </Suspense>
          </>
        ))}
      </Suspense>
    </div>
  );
}

async function Detail({ id, locale, t, readOnly }: { id: string; locale: Locale; t: T; readOnly: string }) {
  await ensureSloTable();
  const [[slo], account] = await Promise.all([SLO_ID.test(id) ? loadSlos({ id }) : Promise.resolve([]), currentAccount()]);
  if (!slo) return <p className="py-8 text-center text-sm opacity-60 fit:col-span-12 fit:row-start-2">{t.notFound}</p>;
  const admin = account?.role === "admin"; // saveSlo / deleteSlo check again: this only shapes the page

  const s = statsSql(slo.windowDays * 86400, { id });
  const d = burndownSql(slo);
  const [[x], buckets] = await Promise.all([query<SloStats>(s.sql, s.params), query<{ t: number; n: number; b: number }>(d.sql, d.params)]);
  const { budget: b, burn1h, burn6h, status } = sloSummary(slo, x);
  const days = perDay(buckets).reverse();

  const int = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 3 });
  const pct1 = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const x1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeZone: "UTC" });
  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });

  const now = await nowSeconds();
  const traces = { ...parseTraceParams({}, now), service: slo.service, endpoint: slo.endpoint || undefined, range: "72h" as const };
  const th = "px-3 py-2 text-right font-medium whitespace-nowrap";
  const td = "px-3 py-2 text-right tabular-nums whitespace-nowrap";

  return (
    <>
      <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-black/10 p-4 dark:border-white/10 fit:col-span-12 fit:row-start-2 fit:gap-1 fit:px-3 fit:py-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="text-base font-semibold wrap-anywhere">{slo.name}</h2>
          <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${STATUS_CLASS[status]}`}>{t.status[status]}</span>
          <Link href={`/${locale}/services/${encodeURIComponent(slo.service)}`} className="text-sm font-medium hover:underline">
            {slo.service}
          </Link>
          <span className="font-mono text-xs wrap-anywhere opacity-70">{slo.endpoint || t.allEndpoints}</span>
          <span className="text-sm">
            {objective(slo, t)} · {t.windows[slo.windowDays]}
          </span>
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
          {([
            [t.cols.current, b.sli === null ? t.noTraffic : pct.format(b.sli)],
            [t.cols.budget, `${pct1.format(b.remaining)} (${t.budgetText.replace("{left}", int.format(b.left)).replace("{allowed}", int.format(b.allowed)).replaceAll("{unit}", t.units[slo.sli])})`],
            [t.cols.burn1h, `${x1.format(burn1h)}×`],
            [t.cols.burn6h, `${x1.format(burn6h)}×`],
          ] as const).map(([k, v]) => (
            <div key={k} className="flex gap-1.5">
              <dt className="opacity-60">{k}</dt>
              <dd className="font-medium">{v}</dd>
            </div>
          ))}
        </dl>
        <p className="flex flex-wrap gap-x-3 text-sm">
          {slo.endpoint && (
            <Link href={`/${locale}/endpoints/${slo.endpointId}${endpointSearch({ ...parseEndpointParams({}, now), service: slo.service, range: "7d" })}`} className={link}>
              {t.links.endpoint}
            </Link>
          )}
          {slo.sli === "availability" ? (
            <Link href={`/${locale}/traces${traceSearch(traces, { status: "error" })}`} className={link}>
              {t.links.errors}
            </Link>
          ) : (
            <Link href={`/${locale}/traces${traceSearch(traces, { min: slo.thresholdMs, sort: "slowest" })}`} className={link}>
              {t.links.slow.replace("{ms}", String(slo.thresholdMs))}
            </Link>
          )}
          <span className="text-xs opacity-60">{t.tracesNote}</span>
        </p>
        <p className="text-xs opacity-60">
          {slo.sli === "latency" && `${t.latencyNote} `}
          {t.rollupNote}
        </p>
      </section>

      <LineChart
        title={t.burndown}
        times={buckets.map((r) => r.t)}
        locale={locale}
        labels={t.chartLabels}
        legend={false}
        fill
        className="h-56 rounded-lg border border-black/10 p-4 dark:border-white/10 fit:col-span-8 fit:row-start-3 fit:h-auto fit:min-h-0 fit:px-3 fit:py-2"
        // Clipped at 0: the chart's y axis starts there; the KPI above shows how far past it the budget went.
        series={[{ name: t.remaining, className: "stroke-emerald-500", values: burndown(buckets, slo.target).map((v) => Math.max(0, v) * 100) }]}
      />

      <FitPanel className="fit:col-span-4 fit:row-start-3" label={t.perDay}>
        <section>
          <h2 className="mb-2 font-semibold">{t.perDay}</h2>
          <table className="w-full text-sm">
            <thead className="bg-background fit:sticky fit:top-0">
              <tr className="bg-black/5 dark:bg-white/5">
                <th className={`${th} text-left`}>{t.dayCols.day}</th>
                <th className={th}>{t.dayCols.sli}</th>
                <th className={th}>
                  {t.dayCols.events} ({t.units[slo.sli]})
                </th>
                <th className={th}>
                  {t.dayCols.bad} ({t.units[slo.sli]})
                </th>
              </tr>
            </thead>
            <tbody>
              {days.map((r) => {
                const sli = r.n ? (r.n - r.b) / r.n : null;
                return (
                  <tr key={r.day} className="border-t border-black/10 dark:border-white/10">
                    <td className={`${td} text-left`}>{day.format(r.day * 1000)}</td>
                    <td className={`${td} ${sli !== null && sli * 100 < slo.target ? "font-semibold text-red-600 dark:text-red-400" : ""}`}>{sli === null ? "-" : pct.format(sli)}</td>
                    <td className={td}>{int.format(r.n)}</td>
                    <td className={td}>{int.format(r.b)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>
      </FitPanel>

      <div className="fit:col-span-12 fit:row-start-4">
        {admin ? (
          <details className="rounded-lg border border-black/10 px-3 py-2 dark:border-white/10">
            <summary className="cursor-pointer text-sm font-medium">{t.edit}</summary>
            <div className="flex flex-col gap-2 pt-2">
              <SloForm locale={locale} t={t} slo={slo} />
              <div className="flex items-start gap-3 text-sm">
                {/* Two steps without client JS: open, then confirm. */}
                <details>
                  <summary className="cursor-pointer text-red-700 dark:text-red-400">{t.form.delete}</summary>
                  <form action={deleteSlo} className="pt-1">
                    <input type="hidden" name="locale" value={locale} />
                    <input type="hidden" name="id" value={slo.id} />
                    <input type="hidden" name="service" value={slo.service} />
                    <button type="submit" className="rounded border border-red-300 px-3 py-1 text-red-700 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950/40">
                      {t.form.confirmDelete}
                    </button>
                  </form>
                </details>
                <span className="text-xs opacity-60">{t.by.replace("{t}", abs.format(slo.updated)).replace("{user}", slo.updatedBy)}</span>
              </div>
            </div>
          </details>
        ) : (
          <p className="text-sm font-medium text-amber-700 dark:text-amber-400">{readOnly}</p>
        )}
      </div>
    </>
  );
}
