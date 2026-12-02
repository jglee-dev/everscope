import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { query } from "@/lib/clickhouse";
import { parseScope, scopeWhere, setInstances } from "@/lib/scope";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import AutoRefresh from "@/components/auto-refresh";
import LineChart from "./_charts/line-chart";
import XView from "./xview";
import RuntimeMetrics from "./runtime-metrics";
import RecentLogs from "./recent-logs";
import Instances from "./instances";

// Bucket size scales with the range so each chart has ~30-72 points.
const RANGES = {
  "15m": { seconds: 900, step: 30 },
  "1h": { seconds: 3600, step: 60 },
  "6h": { seconds: 21600, step: 300 },
} as const;
type Range = keyof typeof RANGES;

export async function generateMetadata({ params }: PageProps<"/[lang]/services/[service]">): Promise<Metadata> {
  const [{ service }, { common }] = await Promise.all([params, getDictionary()]);
  return { title: `${decode(service)} · ${common.appName}` };
}

export default async function Page({ params, searchParams }: PageProps<"/[lang]/services/[service]">) {
  const locale = await getLocale();
  const dict = await getDictionary();
  return (
    <div className="flex flex-col gap-6">
      <Suspense fallback={<p className="text-sm opacity-60">{dict.common.loading}</p>}>
        {Promise.all([params, searchParams]).then(([p, sp]) => {
          const range = typeof sp.range === "string" && sp.range in RANGES ? (sp.range as Range) : "15m";
          const { instances } = parseScope(sp);
          return <ServiceDetail service={decode(p.service)} instances={instances} range={range} locale={locale} dict={dict} />;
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

type Props = { service: string; instances: string[]; range: Range; locale: Locale; dict: Dictionary };

function ServiceDetail({ service, instances, range, locale, dict }: Props) {
  const t = dict.service;
  const base = `/${locale}/services/${encodeURIComponent(service)}`;
  const href = (r: Range, group: string[]) => `${base}?${setInstances(new URLSearchParams({ range: r }), group)}`;
  const scoped = { service, instances, range, locale, dict };
  const loading = <p className="text-sm opacity-60">{dict.common.loading}</p>;
  return (
    <>
      <AutoRefresh seconds={10} />
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-1">
          <h1 className="text-2xl font-semibold tracking-tight break-all">{service}</h1>
          {instances.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-xs">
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
                    href={href(range, instances.filter((i) => i !== id))}
                    aria-label={t.removeInstance.replace("{id}", id)}
                    title={t.removeInstance.replace("{id}", id)}
                    className="rounded-full px-1.5 leading-5 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15"
                  >
                    ✕
                  </Link>
                </span>
              ))}
              {instances.length > 1 && (
                <Link href={href(range, [])} className="text-sky-600 hover:underline dark:text-sky-400">
                  {t.clearInstance}
                </Link>
              )}
            </div>
          )}
        </div>
        <nav aria-label={t.range} className="flex rounded-md border border-black/10 dark:border-white/10 text-sm">
          {(Object.keys(RANGES) as Range[]).map((r) => (
            <Link
              key={r}
              href={href(r, instances)}
              aria-current={r === range ? "page" : undefined}
              className={`px-3 py-1 ${r === range ? "bg-black/10 dark:bg-white/15 font-medium" : "opacity-70 hover:opacity-100"}`}
            >
              {t.ranges[r]}
            </Link>
          ))}
        </nav>
      </div>
      <Suspense fallback={loading}>
        <Instances {...scoped} seconds={RANGES[range].seconds} />
      </Suspense>
      <Suspense fallback={loading}>
        <Charts {...scoped} />
      </Suspense>
      <XView service={service} instances={instances} locale={locale} t={dict.xview} />
      <Suspense fallback={loading}>
        <Endpoints {...scoped} />
      </Suspense>
      <Suspense fallback={loading}>
        <RecentLogs {...scoped} seconds={RANGES[range].seconds} />
      </Suspense>
      <Suspense fallback={loading}>
        <RuntimeMetrics service={service} instances={instances} locale={locale} t={dict.runtime} />
      </Suspense>
    </>
  );
}

type Bucket = { t: number; n: number; errors: number; avg: number; p95: number };

async function Charts({ service, instances, range, locale, dict }: Props) {
  const t = dict.service;
  const { seconds, step } = RANGES[range];
  const scope = scopeWhere({ instances });
  // shortcut: the newest bucket is partial, so its TPS dips; drop it if that confuses users.
  const rows = await query<Bucket>(
    `SELECT intDiv(toUnixTimestamp(Timestamp), {step:UInt32}) * {step:UInt32} AS t,
            count() AS n, countIf(StatusCode = 'Error') AS errors,
            avg(Duration) / 1e6 AS avg, quantile(0.95)(Duration) / 1e6 AS p95
     FROM otel_traces
     WHERE ServiceName = {service:String} AND SpanKind = 'Server'${scope.sql}
       -- Same step-aligned start as WITH FILL below so the first bucket is complete.
       AND Timestamp >= toDateTime(intDiv(toUnixTimestamp(now()) - {seconds:UInt32}, {step:UInt32}) * {step:UInt32})
     GROUP BY t
     ORDER BY t WITH FILL
       FROM intDiv(toUnixTimestamp(now()) - {seconds:UInt32}, {step:UInt32}) * {step:UInt32}
       TO toUnixTimestamp(now()) STEP {step:UInt32}`,
    { service, seconds, step, ...scope.params },
  );
  if (!rows.some((r) => r.n > 0)) return <p className="text-sm opacity-60">{dict.common.noData}</p>;

  const times = rows.map((r) => r.t);
  const labels = { avg: t.avg, max: t.max };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <LineChart
        title={t.tpsChart}
        times={times}
        locale={locale}
        labels={labels}
        series={[
          { name: t.tps, className: "stroke-blue-500", values: rows.map((r) => r.n / step) },
          { name: t.errorsPerSec, className: "stroke-red-500", values: rows.map((r) => r.errors / step) },
        ]}
      />
      <LineChart
        title={t.responseChart}
        times={times}
        locale={locale}
        labels={labels}
        series={[
          // Empty buckets have no latency: NaN makes the chart leave a gap instead of dropping to 0.
          { name: t.avg, className: "stroke-emerald-500", values: rows.map((r) => (r.n ? r.avg : NaN)) },
          { name: t.p95, className: "stroke-amber-500", values: rows.map((r) => (r.n ? r.p95 : NaN)) },
        ]}
      />
    </div>
  );
}

type Endpoint = { name: string; n: number; avg: number; p95: number; max: number; errorRate: number };

async function Endpoints({ service, instances, range, locale, dict }: Props) {
  const t = dict.service;
  const scope = scopeWhere({ instances });
  const rows = await query<Endpoint>(
    `SELECT SpanName AS name, count() AS n, avg(Duration) / 1e6 AS avg,
            quantile(0.95)(Duration) / 1e6 AS p95, max(Duration) / 1e6 AS max,
            countIf(StatusCode = 'Error') / count() AS errorRate
     FROM otel_traces
     WHERE ServiceName = {service:String} AND SpanKind = 'Server' AND Timestamp >= now() - {seconds:UInt32}${scope.sql}
     GROUP BY name ORDER BY n DESC LIMIT 50`,
    { service, seconds: RANGES[range].seconds, ...scope.params },
  );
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
                  <td className="px-3 py-2 font-mono break-all">{r.name}</td>
                  <td className={td}>{int.format(r.n)}</td>
                  <td className={td}>{ms.format(r.avg)}</td>
                  <td className={td}>{ms.format(r.p95)}</td>
                  <td className={td}>{ms.format(r.max)}</td>
                  <td className={`${td} ${r.errorRate > 0.05 ? "text-red-600 dark:text-red-400 font-semibold" : ""}`}>
                    {pct.format(r.errorRate)}
                    {r.errorRate > 0.05 && (
                      <span className="ml-2 rounded px-1.5 py-0.5 text-xs font-medium bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300">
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
