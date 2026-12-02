import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { query } from "@/lib/clickhouse";

export type RuntimeMetricsProps = { service: string; locale: Locale; t: Dictionary["runtime"] };

type Card = { label: string; points: number[]; format: (v: number) => string; sub?: string };

// Gauges and non-monotonic (up-down) sums: add attribute series at each scrape, then average per minute.
async function series(table: "gauge" | "sum", service: string, metric: string, attrKey = "", attrVal = "") {
  const rows = await query<{ v: number }>(
    `SELECT toStartOfMinute(ts) AS t, avg(v) AS v FROM (
       SELECT TimeUnix AS ts, sum(Value) AS v FROM otel_metrics_${table}
       WHERE ServiceName = {service:String} AND MetricName = {metric:String}
         AND TimeUnix > now() - INTERVAL 15 MINUTE
         AND ({attrKey:String} = '' OR Attributes[{attrKey:String}] = {attrVal:String})
       GROUP BY ts
     ) GROUP BY t ORDER BY t`,
    { service, metric, attrKey, attrVal },
  );
  return rows.map((r) => r.v);
}

// GC histograms are cumulative: take per-series deltas of Sum (seconds) between minutes, treating a drop as a reset.
async function gcSecondsPerMinute(service: string, metric: string) {
  const rows = await query<{ v: number }>(
    `SELECT t, sum(d) AS v FROM (
       SELECT t, s - lagInFrame(s, 1, s) OVER (PARTITION BY a ORDER BY t ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS d0,
              if(d0 < 0, s, d0) AS d
       FROM (
         SELECT Attributes AS a, toStartOfMinute(TimeUnix) AS t, max(Sum) AS s FROM otel_metrics_histogram
         WHERE ServiceName = {service:String} AND MetricName = {metric:String}
           AND TimeUnix > now() - INTERVAL 16 MINUTE
         GROUP BY a, t
       )
     ) WHERE t > now() - INTERVAL 15 MINUTE GROUP BY t ORDER BY t`,
    { service, metric },
  );
  return rows.map((r) => r.v);
}

async function detectRuntime(service: string): Promise<"jvm" | "node" | null> {
  const [row] = await query<{ jvm: number; node: number }>(
    `SELECT countIf(MetricName LIKE 'jvm.%') AS jvm,
            countIf(MetricName LIKE 'nodejs.%' OR MetricName LIKE 'v8js.%') AS node
     FROM (
       SELECT MetricName FROM otel_metrics_gauge WHERE ServiceName = {service:String} AND TimeUnix > now() - INTERVAL 15 MINUTE
       UNION ALL
       SELECT MetricName FROM otel_metrics_sum WHERE ServiceName = {service:String} AND TimeUnix > now() - INTERVAL 15 MINUTE
     )`,
    { service },
  );
  if (row?.jvm) return "jvm";
  if (row?.node) return "node";
  return null;
}

const last = (xs: number[]) => xs[xs.length - 1];

export default async function RuntimeMetrics({ service, locale, t }: RuntimeMetricsProps) {
  const runtime = await detectRuntime(service);
  if (!runtime) return <p className="text-sm text-zinc-500 dark:text-zinc-400">{t.empty}</p>;

  const mbFmt = new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 0 });
  const mb = (bytes: number) => mbFmt.format(bytes / 1024 / 1024);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format;
  const msFmt = new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", maximumFractionDigits: 1 });
  const ms = (seconds: number) => msFmt.format(seconds * 1000);
  const int = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format;

  let cards: Card[];
  if (runtime === "jvm") {
    const [heap, heapLimit, cpu, gc, threads, dbUsed, dbMax] = await Promise.all([
      series("sum", service, "jvm.memory.used", "jvm.memory.type", "heap"),
      series("sum", service, "jvm.memory.limit", "jvm.memory.type", "heap"),
      series("gauge", service, "jvm.cpu.recent_utilization"),
      gcSecondsPerMinute(service, "jvm.gc.duration"),
      series("sum", service, "jvm.thread.count"),
      series("sum", service, "db.client.connections.usage", "state", "used"),
      series("sum", service, "db.client.connections.max"),
    ]);
    cards = [
      { label: t.heap, points: heap, format: mb, sub: heapLimit.length ? t.ofLimit.replace("{limit}", mb(last(heapLimit))) : undefined },
      { label: t.cpu, points: cpu, format: pct },
      { label: t.gc, points: gc, format: ms },
      { label: t.threads, points: threads, format: int },
    ];
    if (dbUsed.length)
      cards.push({ label: t.dbPool, points: dbUsed, format: int, sub: dbMax.length ? t.ofLimit.replace("{limit}", int(last(dbMax))) : undefined });
  } else {
    const [heap, heapTotal, p99, p50, util, gc] = await Promise.all([
      series("gauge", service, "v8js.memory.heap.used"),
      series("sum", service, "v8js.memory.heap.space.size"),
      series("gauge", service, "nodejs.eventloop.delay.p99"),
      series("gauge", service, "nodejs.eventloop.delay.p50"),
      series("gauge", service, "nodejs.eventloop.utilization"),
      gcSecondsPerMinute(service, "v8js.gc.duration"),
    ]);
    cards = [
      { label: t.heap, points: heap, format: mb, sub: heapTotal.length ? t.ofLimit.replace("{limit}", mb(last(heapTotal))) : undefined },
      { label: t.eventLoopP99, points: p99, format: ms, sub: p50.length ? t.eventLoopP50.replace("{value}", ms(last(p50))) : undefined },
      { label: t.eventLoopUtil, points: util, format: pct },
      { label: t.gc, points: gc, format: ms },
    ];
  }

  return (
    <section>
      <div className="mb-3 flex items-baseline gap-2">
        <h2 className="text-lg font-semibold">{t.title}</h2>
        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{t.runtimes[runtime]}</span>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">{t.subtitle}</span>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        {cards.map((c) => (
          <div key={c.label} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800">
            <div className="text-xs text-zinc-500 dark:text-zinc-400">{c.label}</div>
            <div className="mt-1 text-xl font-semibold tabular-nums">{c.points.length ? c.format(last(c.points)) : "–"}</div>
            <div className="h-4 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">{c.sub}</div>
            <Sparkline points={c.points} />
          </div>
        ))}
      </div>
    </section>
  );
}

function Sparkline({ points }: { points: number[] }) {
  if (points.length < 2) return <div className="mt-2 h-8" />;
  const max = Math.max(...points);
  const min = Math.min(...points);
  const range = max - min || 1;
  const d = points.map((v, i) => `${(i / (points.length - 1)) * 100},${30 - ((v - min) / range) * 28}`).join(" ");
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="mt-2 h-8 w-full text-sky-600 dark:text-sky-400" aria-hidden>
      <polyline points={d} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
