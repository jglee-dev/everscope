import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { query } from "@/lib/clickhouse";
import { parseScope, scopeWhere, setInstances } from "@/lib/scope";
import { ENDPOINT_ID_SQL, endpointSearch } from "@/lib/endpoints";
import { RAW_TTL_SECONDS, SERVICE_LIMITS, SERVICE_RANGES as RANGES, serviceSource, type ServiceRange as Range } from "@/lib/rollups";
import { endSql, fillSql, parseWindow, setWindow, windowParams, windowStep, windowWhere, type TimeWindow } from "@/lib/time-window";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel, { FIT_FIRST } from "@/components/fit-panel";
import WindowPicker from "@/components/window-picker";
import LineChart from "./_charts/line-chart";
import XView from "./xview";
import RuntimeMetrics from "./runtime-metrics";
import RecentLogs from "./recent-logs";
import Instances from "./instances";
import Versions from "./versions";
import { limitsFor } from "../../_dashboard/instances";
import { loadRules } from "../../_dashboard/overview";
import { AnomalyChips, loadBaselines } from "../../_dashboard/anomaly";
import { WEEK } from "@/lib/anomaly";
import { nowSeconds } from "@/lib/clock";

export async function generateMetadata({ params }: PageProps<"/[lang]/services/[service]">): Promise<Metadata> {
  const [{ service }, { common }] = await Promise.all([params, getDictionary()]);
  return { title: `${decode(service)} · ${common.appName}` };
}

export default async function Page({ params, searchParams }: PageProps<"/[lang]/services/[service]">) {
  const locale = await getLocale();
  const dict = await getDictionary();
  return (
    // PC screens (the `fit` variant, >= 1280x760) get a one-screen grid with no page scroll; panels scroll inside:
    //   header (name, instances, range)
    //   charts (TPS, response)           | X-View
    //   instances over versions          | endpoints over recent logs
    //   runtime metrics
    // Smaller screens stack the same sections in DOM order and scroll as a normal page.
    <div
      data-fit-screen
      className="grid gap-6 fit:h-full fit:grid-cols-12 fit:grid-rows-[auto_clamp(11rem,27vh,20rem)_minmax(0,1fr)_auto] fit:gap-3"
    >
      <Suspense fallback={<p className="text-sm opacity-60">{dict.common.loading}</p>}>
        {Promise.all([params, searchParams]).then(async ([p, sp]) => {
          const range = typeof sp.range === "string" && sp.range in RANGES ? (sp.range as Range) : "15m";
          const { instances } = parseScope(sp);
          const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);
          const w = parseWindow(str(sp.from), str(sp.to), RANGES[range].seconds, SERVICE_LIMITS, await nowSeconds());
          return <ServiceDetail service={decode(p.service)} instances={instances} range={range} w={w} locale={locale} dict={dict} />;
        })}
      </Suspense>
    </div>
  );
}

// Next may hand us an already-decoded segment; a stray "%" would then make decodeURIComponent throw.
function decode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

type Props = { service: string; instances: string[]; range: Range; w: TimeWindow; locale: Locale; dict: Dictionary };

function ServiceDetail({ service, instances, range, w, locale, dict }: Props) {
  const t = dict.service;
  const base = `/${locale}/services/${encodeURIComponent(service)}`;
  // `win`: keep the absolute window (instance chips); range buttons leave it out.
  const href = (r: Range, group: string[], win?: TimeWindow) => `${base}?${setWindow(setInstances(new URLSearchParams({ range: r }), group), win)}`;
  const scoped = { service, instances, range, w, locale, dict };
  const loading = <p className="text-sm opacity-60">{dict.common.loading}</p>;
  return (
    <>
      {/* An absolute window does not change: nothing to refresh. */}
      {!w.absolute && <AutoRefresh seconds={10} />}
      <div className="flex flex-wrap items-center justify-between gap-4 fit:col-span-12 fit:row-start-1 fit:gap-x-6 fit:gap-y-1">
        <div className="flex min-w-0 flex-col gap-1 fit:flex-row fit:flex-wrap fit:items-center fit:gap-x-4">
          <h1 className="text-2xl font-semibold tracking-tight break-all fit:text-xl">{service}</h1>
          {/* Service-wide only: hidden on an instance scope, where it would read as the instance's. */}
          {instances.length === 0 && (
            <Suspense>
              <Usual {...scoped} />
            </Suspense>
          )}
          {instances.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs fit:max-h-14 fit:overflow-y-auto">
              <span className="opacity-70">
                {instances.length > 1 ? t.instanceGroup.replace("{n}", String(instances.length)) : t.instance}:
              </span>
              {instances.map((id) => (
                <span
                  key={id}
                  className="flex items-center gap-1 rounded-full border border-sky-300 bg-sky-50 py-0.5 pl-2.5 pr-1 dark:border-sky-700 dark:bg-sky-950/40"
                >
                  <span className="font-mono font-medium break-all">{id}</span>
                  <Link
                    href={href(range, instances.filter((i) => i !== id), w)}
                    aria-label={t.removeInstance.replace("{id}", id)}
                    title={t.removeInstance.replace("{id}", id)}
                    className="rounded-full px-1.5 leading-5 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                  >
                    ✕
                  </Link>
                </span>
              ))}
              {instances.length > 1 && (
                <Link href={href(range, [], w)} className="text-sky-600 hover:underline dark:text-sky-400">
                  {t.clearInstance}
                </Link>
              )}
            </div>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {w.from < w.now - RAW_TTL_SECONDS && <p className="text-xs opacity-60">{dict.runtime.retentionNote}</p>}
        <WindowPicker w={w} limits={SERVICE_LIMITS} locale={locale} t={dict.time} />
        <nav aria-label={t.range} className="flex rounded-md border border-black/10 dark:border-white/10 text-sm">
          {(Object.keys(RANGES) as Range[]).map((r) => {
            const on = r === range && !w.absolute;
            return (
              <Link
                key={r}
                href={href(r, instances)}
                aria-current={on ? "page" : undefined}
                className={`px-3 py-1 ${on ? "bg-black/10 dark:bg-white/15 font-medium" : "opacity-70 hover:opacity-100"}`}
              >
                {t.ranges[r]}
              </Link>
            );
          })}
        </nav>
        </div>
      </div>
      {/* DOM order matches the fit layout (row by row) so focus and reading order follow what is on screen. */}
      <div className="flex min-w-0 flex-col fit:col-span-8 fit:col-start-1 fit:row-start-2 fit:min-h-0">
        <Suspense fallback={loading}>
          <Charts {...scoped} />
        </Suspense>
      </div>
      <XView
        service={service}
        instances={instances}
        locale={locale}
        t={dict.xview}
        className="flex min-h-0 min-w-0 flex-col rounded-lg border border-zinc-200 p-4 dark:border-zinc-800 fit:col-span-4 fit:col-start-9 fit:row-start-2 fit:px-3 fit:py-2"
        canvasBoxClassName="h-72 fit:h-auto fit:min-h-24 fit:flex-1"
      />
      <div className="flex flex-col gap-6 fit:col-span-7 fit:col-start-1 fit:row-start-3 fit:min-h-0 fit:gap-3">
        {/* The first panel of each column keeps its natural height (up to 60%); the second scrolls in what is left. */}
        <FitPanel className={FIT_FIRST}>
          <Suspense fallback={loading}>
            <Instances {...scoped} />
          </Suspense>
        </FitPanel>
        <FitPanel>
          <Suspense fallback={loading}>
            <Versions {...scoped} />
          </Suspense>
        </FitPanel>
      </div>
      <div className="flex min-w-0 flex-col gap-6 fit:col-span-5 fit:col-start-8 fit:row-start-3 fit:min-h-0 fit:gap-3">
        <FitPanel className={FIT_FIRST} label={t.endpoints}>
          <Suspense fallback={loading}>
            <Endpoints {...scoped} />
          </Suspense>
        </FitPanel>
        <FitPanel>
          <Suspense fallback={loading}>
            <RecentLogs {...scoped} />
          </Suspense>
        </FitPanel>
      </div>
      {/* Capped: with many instances each card lists one line per instance and would squeeze row 3 to nothing. */}
      <FitPanel className="fit:col-span-12 fit:row-start-4 fit:max-h-[24vh]">
        <Suspense fallback={loading}>
          <RuntimeMetrics service={service} instances={instances} locale={locale} t={dict.runtime} />
        </Suspense>
      </FitPanel>
    </>
  );
}

/** Service-level "vs usual" chips for the page's window (shown unscoped only). */
async function Usual({ service, w, locale, dict }: Props) {
  return <AnomalyChips b={(await loadBaselines(w, service)).get(service)} locale={locale} t={dict.anomaly} />;
}

type Bucket = { t: number; secs: number; n: number; errors: number; avg: number; p95: number };
type LastWeekBucket = Pick<Bucket, "t" | "secs" | "n" | "p95">;

async function Charts({ service, instances, range, w, locale, dict }: Props) {
  const t = dict.service;
  const src = await serviceSource(w);
  const step = windowStep(w, RANGES[range].step, src.rollup ? 60 : 1);
  const scope = scopeWhere({ instances }, src.instance);
  const lwStep = Math.max(60, step); // last week reads the rollup: whole minutes
  // secs: seconds the bucket covers so far, so the newest (partial) bucket's rate is not diluted (2h buckets on 7d).
  // WITH FILL rows have secs = 0 and n = 0.
  const [rows, lastWeek] = await Promise.all([query<Bucket>(
    `SELECT intDiv(toUnixTimestamp(${src.ts}), {step:UInt32}) * {step:UInt32} AS t,
            least({step:UInt32}, greatest(1, ${endSql(w)} - t)) AS secs,
            ${src.calls} AS n, ${src.errors} AS errors, ${src.avgMs} AS avg, ${src.p95Ms} AS p95
     FROM ${src.table}
     WHERE ServiceName = {service:String} AND ${src.where}${scope.sql}
       -- Same step-aligned start as WITH FILL below so the first bucket is complete.
       AND ${windowWhere(w, src.ts, true)}
     GROUP BY t
     ORDER BY t ${fillSql(w)}`,
    { service, ...windowParams(w), step, ...scope.params },
  ), loadLastWeek(service, instances, w, lwStep)]);
  if (!rows.some((r) => r.n > 0)) return <p className="text-sm opacity-60">{dict.common.noData}</p>;

  const times = rows.map((r) => r.t);
  const labels = { avg: t.avg, max: t.max };
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="grid gap-4 lg:grid-cols-2 fit:min-h-0 fit:flex-1 fit:gap-3">
        <LineChart
          title={t.tpsChart}
          times={times}
          locale={locale}
          labels={labels}
          fill
          zoom={dict.time.zoomHint}
          className={CHART}
          series={[
            { name: t.tps, className: "stroke-blue-500", values: rows.map((r) => r.n / (r.secs || step)) },
            { name: t.errorsPerSec, className: "stroke-red-500", values: rows.map((r) => r.errors / (r.secs || step)) },
            ...lastWeekSeries(lastWeek, times, lwStep, dict.anomaly.lastWeek, LAST_WEEK, (b) => b.n / b.secs),
          ]}
        />
        <LineChart
          title={t.responseChart}
          times={times}
          locale={locale}
          labels={labels}
          fill
          zoom={dict.time.zoomHint}
          className={CHART}
          series={[
            // Empty buckets have no latency: NaN makes the chart leave a gap instead of dropping to 0.
            { name: t.avg, className: "stroke-emerald-500", values: rows.map((r) => (r.n ? r.avg : NaN)) },
            { name: t.p95, className: "stroke-amber-500", values: rows.map((r) => (r.n ? r.p95 : NaN)) },
            ...lastWeekSeries(lastWeek, times, lwStep, dict.anomaly.lastWeekP95, LAST_WEEK_P95, (b) => b.p95),
          ]}
        />
      </div>
      {src.rollup && <p className="mt-1 text-xs opacity-60">{t.rollupNote}</p>}
    </div>
  );
}

// Dashed, dimmer twins of the TPS and p95 lines.
const LAST_WEEK = "stroke-blue-500 opacity-60 [stroke-dasharray:4_3]";
const LAST_WEEK_P95 = "stroke-amber-500 opacity-60 [stroke-dasharray:4_3]";

/**
 * The same window and scope 7 days earlier, from the rollup (raw spans are gone by then), keyed by the bucket it lines up with
 * now: t = bucket of (ts + 7 days). `step` is whole minutes (rollup rows). Empty if unreadable.
 */
async function loadLastWeek(service: string, instances: string[], w: TimeWindow, step: number): Promise<Map<number, LastWeekBucket>> {
  const lw: TimeWindow = { ...w, from: w.from - WEEK, to: w.to - WEEK, absolute: true };
  const src = await serviceSource(lw);
  if (!src.rollup) return new Map(); // no rollup table yet: nothing that old
  const scope = scopeWhere({ instances }, src.instance);
  try {
    const rows = await query<LastWeekBucket>(
      // secs: like the current series, the newest bucket only covers up to lw.to (in whole rollup minutes).
      `SELECT intDiv(toUnixTimestamp(${src.ts}) + ${WEEK}, {step:UInt32}) * {step:UInt32} AS t,
              least({step:UInt32}, greatest(60, intDiv({to:UInt32} + ${WEEK} - t + 59, 60) * 60)) AS secs,
              ${src.calls} AS n, ${src.p95Ms} AS p95
       FROM ${src.table}
       WHERE ServiceName = {service:String} AND ${src.where}${scope.sql} AND ${windowWhere(lw, src.ts, true)}
       GROUP BY t`,
      { service, ...windowParams(lw), step, ...scope.params },
    );
    return new Map(rows.map((r) => [r.t, r]));
  } catch (e) {
    console.error("last week's series unavailable", e);
    return new Map();
  }
}

/** One dashed series over this chart's times (sub-minute buckets reuse their minute); none when last week had no data. */
function lastWeekSeries(lw: Map<number, LastWeekBucket>, times: number[], step: number, name: string, className: string, value: (b: LastWeekBucket) => number) {
  if (!lw.size) return [];
  return [{ name, className, values: times.map((t) => {
    const b = lw.get(Math.floor(t / step) * step);
    return b?.n ? value(b) : NaN;
  }) }];
}

// Fixed height on small screens; on fit screens the chart stretches to the grid row.
const CHART = "h-64 rounded-lg border border-black/10 p-4 dark:border-white/10 fit:h-auto fit:min-h-0 fit:px-3 fit:py-2";

type Endpoint = { id: string; name: string; n: number; avg: number; p95: number; max: number; errorRate: number };

async function Endpoints({ service, instances, range, w, locale, dict }: Props) {
  const t = dict.service;
  const src = await serviceSource(w);
  const scope = scopeWhere({ instances }, src.instance);
  const rows = await query<Endpoint>(
    `SELECT SpanName AS name, ${ENDPOINT_ID_SQL} AS id, ${src.calls} AS n, ${src.avgMs} AS avg, ${src.p95Ms} AS p95, ${src.maxMs} AS max,
            ${src.errors} / n AS errorRate
     FROM ${src.table}
     WHERE ServiceName = {service:String} AND ${src.where} AND ${windowWhere(w, src.ts)}${scope.sql}
     GROUP BY ServiceName, SpanName ORDER BY n DESC LIMIT 50`,
    { service, ...windowParams(w), ...scope.params },
  );
  const high = limitsFor(await loadRules(), service).errorPct / 100;
  const int = new Intl.NumberFormat(locale);
  const ms = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const th = "px-3 py-2 font-medium text-right";
  const td = "px-3 py-2 text-right tabular-nums";

  return (
    <section>
      <h2 className="text-lg font-semibold mb-2">{t.endpoints}</h2>
      {rows.length === 0 ? (
        <p className="text-sm opacity-60">{dict.common.noData}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10">
          <table className="w-full text-sm">
            <thead className="bg-black/5 dark:bg-white/5">
              <tr>
                <th className="px-3 py-2 font-medium text-left">{t.endpoint}</th>
                <th className={th}>{t.count}</th>
                <th className={th}>{t.avgMs}</th>
                <th className={th}>{t.p95Ms}</th>
                <th className={th}>{t.maxMs}</th>
                <th className={th}>{t.errorRate}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.name} className="border-t border-black/10 dark:border-white/10">
                  <td className="min-w-36 px-3 py-2 font-mono wrap-anywhere">
                    <Link href={`/${locale}/endpoints/${r.id}${endpointSearch({ service, instances, range, sort: "total", q: "", w })}`} className="hover:underline">{r.name}</Link>
                  </td>
                  <td className={td}>{int.format(r.n)}</td>
                  <td className={td}>{ms.format(r.avg)}</td>
                  <td className={td}>{ms.format(r.p95)}</td>
                  <td className={td}>{ms.format(r.max)}</td>
                  <td className={`${td} ${r.errorRate >= high ? "text-red-600 dark:text-red-400 font-semibold" : ""}`}>
                    {pct.format(r.errorRate)}
                    {r.errorRate >= high && (
                      <span className="ml-2 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300">
                        {t.highErrors}
                      </span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
