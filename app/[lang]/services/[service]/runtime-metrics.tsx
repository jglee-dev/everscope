import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { query } from "@/lib/clickhouse";
import { INSTANCE_COL, INSTANCE_STALE_SEC, scopeWhere } from "@/lib/scope";
import { lastFinite, pivot } from "./_charts/pivot";

export type RuntimeMetricsProps = { service: string; instances: string[]; locale: Locale; t: Dictionary["runtime"] };

type Lines = Map<string, number[]>; // instance id -> per-minute values (NaN = gap)
type Card = { label: string; lines: Lines; format: (v: number) => string; sub?: string };

// Gauges and non-monotonic (up-down) sums: add attribute series at each scrape, then average per minute.
// Grouped per instance: gauges like heap or threads must never be summed across instances.
async function series(table: "gauge" | "sum", service: string, instances: string[], metric: string, attrKey = "", attrVal = "") {
  const scope = scopeWhere({ instances });
  const rows = await query<{ k: string; t: number; v: number }>(
    `SELECT k, toUnixTimestamp(toStartOfMinute(ts)) AS t, avg(v) AS v FROM (
       SELECT ${INSTANCE_COL} AS k, TimeUnix AS ts, sum(Value) AS v FROM otel_metrics_${table}
       WHERE ServiceName = {service:String} AND MetricName = {metric:String}
         AND TimeUnix > now() - INTERVAL 15 MINUTE
         AND ({attrKey:String} = '' OR Attributes[{attrKey:String}] = {attrVal:String})${scope.sql}
       GROUP BY k, ts
     ) GROUP BY k, t ORDER BY t`,
    { service, metric, attrKey, attrVal, ...scope.params },
  );
  return pivot(rows).lines;
}

// GC histograms are cumulative: take per-series deltas of Sum (seconds) between minutes, treating a drop as a reset.
async function gcSecondsPerMinute(service: string, instances: string[], metric: string) {
  const scope = scopeWhere({ instances });
  const rows = await query<{ k: string; t: number; v: number }>(
    `SELECT k, toUnixTimestamp(t) AS t, sum(d) AS v FROM (
       SELECT k, t, s - lagInFrame(s, 1, s) OVER (PARTITION BY k, a ORDER BY t ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS d0,
              if(d0 < 0, s, d0) AS d
       FROM (
         SELECT ${INSTANCE_COL} AS k, Attributes AS a, toStartOfMinute(TimeUnix) AS t, max(Sum) AS s FROM otel_metrics_histogram
         WHERE ServiceName = {service:String} AND MetricName = {metric:String}
           AND TimeUnix > now() - INTERVAL 16 MINUTE${scope.sql}
         GROUP BY k, a, t
       )
     ) WHERE t > now() - INTERVAL 15 MINUTE GROUP BY k, t ORDER BY t`,
    { service, metric, ...scope.params },
  );
  return pivot(rows).lines;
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

// Instances with any trace or metric in the stale window (same rule as the Instances panel).
async function liveInstances(service: string) {
  const rows = await query<{ inst: string }>(
    `SELECT DISTINCT inst FROM (
       SELECT ${INSTANCE_COL} AS inst FROM otel_traces WHERE ServiceName = {service:String} AND Timestamp >= now() - INTERVAL {stale:UInt32} SECOND
       UNION ALL
       SELECT ${INSTANCE_COL} FROM otel_metrics_gauge WHERE ServiceName = {service:String} AND TimeUnix >= now() - INTERVAL {stale:UInt32} SECOND
     )`,
    { service, stale: INSTANCE_STALE_SEC },
  );
  return new Set(rows.map((r) => r.inst));
}

// Literal classes so Tailwind picks them up. Colours are by position in the sorted instance list, so they never collide.
const STROKES = [
  "stroke-sky-600 dark:stroke-sky-400",
  "stroke-amber-600 dark:stroke-amber-400",
  "stroke-emerald-600 dark:stroke-emerald-400",
  "stroke-violet-600 dark:stroke-violet-400",
  "stroke-fuchsia-600 dark:stroke-fuchsia-400",
  "stroke-stone-500 dark:stroke-stone-300",
];

// Only meaningful when a single instance is shown (the "of {limit}" line under a card).
const only = (lines: Lines) => (lines.size === 1 ? lastFinite([...lines.values()][0]) : undefined);

export default async function RuntimeMetrics({ service, instances, locale, t }: RuntimeMetricsProps) {
  // With no instance group chosen, drop replaced/stopped instances so their last values do not read as live
  // (the Instances panel lists them as "no data"). If nothing is live, keep everything.
  const [runtime, live] = await Promise.all([detectRuntime(service), instances.length ? null : liveInstances(service)]);
  const keep = (lines: Lines) => {
    if (live?.size) for (const id of [...lines.keys()]) if (!live.has(id)) lines.delete(id);
    return lines;
  };
  if (!runtime) return <p className="text-sm text-zinc-500 dark:text-zinc-400">{t.empty}</p>;

  const mbFmt = new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 0 });
  const mb = (bytes: number) => mbFmt.format(bytes / 1024 / 1024);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format;
  const msFmt = new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", maximumFractionDigits: 1 });
  const ms = (seconds: number) => msFmt.format(seconds * 1000);
  const int = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format;
  const ofLimit = (lines: Lines, f: (v: number) => string) => {
    const v = only(lines);
    return v === undefined ? undefined : t.ofLimit.replace("{limit}", f(v));
  };

  let cards: Card[];
  if (runtime === "jvm") {
    const [heap, heapLimit, cpu, gc, threads, dbUsed, dbMax] = await Promise.all([
      series("sum", service, instances, "jvm.memory.used", "jvm.memory.type", "heap"),
      series("sum", service, instances, "jvm.memory.limit", "jvm.memory.type", "heap"),
      series("gauge", service, instances, "jvm.cpu.recent_utilization"),
      gcSecondsPerMinute(service, instances, "jvm.gc.duration"),
      series("sum", service, instances, "jvm.thread.count"),
      series("sum", service, instances, "db.client.connections.usage", "state", "used"),
      series("sum", service, instances, "db.client.connections.max"),
    ]).then((all) => all.map(keep));
    cards = [
      { label: t.heap, lines: heap, format: mb, sub: ofLimit(heapLimit, mb) },
      { label: t.cpu, lines: cpu, format: pct },
      { label: t.gc, lines: gc, format: ms },
      { label: t.threads, lines: threads, format: int },
    ];
    if (dbUsed.size) cards.push({ label: t.dbPool, lines: dbUsed, format: int, sub: ofLimit(dbMax, int) });
  } else {
    const [heap, heapTotal, p99, p50, util, gc] = await Promise.all([
      series("gauge", service, instances, "v8js.memory.heap.used"),
      series("sum", service, instances, "v8js.memory.heap.space.size"),
      series("gauge", service, instances, "nodejs.eventloop.delay.p99"),
      series("gauge", service, instances, "nodejs.eventloop.delay.p50"),
      series("gauge", service, instances, "nodejs.eventloop.utilization"),
      gcSecondsPerMinute(service, instances, "v8js.gc.duration"),
    ]).then((all) => all.map(keep));
    const p50Now = only(p50);
    cards = [
      { label: t.heap, lines: heap, format: mb, sub: ofLimit(heapTotal, mb) },
      { label: t.eventLoopP99, lines: p99, format: ms, sub: p50Now === undefined ? undefined : t.eventLoopP50.replace("{value}", ms(p50Now)) },
      { label: t.eventLoopUtil, lines: util, format: pct },
      { label: t.gc, lines: gc, format: ms },
    ];
  }

  const ids = [...new Set(cards.flatMap((c) => [...c.lines.keys()]))].sort();
  const stroke = (id: string) => STROKES[ids.indexOf(id) % STROKES.length];
  const multi = ids.length > 1;

  return (
    <section>
      <div className="mb-3 flex flex-wrap items-baseline gap-2 fit:mb-1">
        <h2 className="text-lg font-semibold">{t.title}</h2>
        <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-xs text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">{t.runtimes[runtime]}</span>
        <span className="text-xs text-zinc-500 dark:text-zinc-400">{t.subtitle}</span>
        {multi && <span className="text-xs text-zinc-500 dark:text-zinc-400">· {t.perInstance}</span>}
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-5">
        {cards.map((c) => {
          const lines = [...c.lines].map(([id, values]) => ({ id, values, className: stroke(id) }));
          const single = lines.length === 1 ? lastFinite(lines[0].values) : undefined;
          return (
            <div key={c.label} className="rounded-lg border border-zinc-200 p-3 dark:border-zinc-800 fit:px-3 fit:py-1.5">
              <div className="text-xs text-zinc-500 dark:text-zinc-400">{c.label}</div>
              {multi ? (
                // Current value per instance: never a sum across instances.
                <ul className="mt-1 space-y-0.5 text-xs">
                  {lines.map((l) => {
                    const v = lastFinite(l.values);
                    return (
                      <li key={l.id} className="flex items-center gap-1.5">
                        <Swatch className={l.className} />
                        <span className="min-w-0 flex-1 truncate font-mono" title={l.id}>{l.id || t.unknownInstance}</span>
                        <span className="font-semibold tabular-nums">{v === undefined ? "–" : c.format(v)}</span>
                      </li>
                    );
                  })}
                </ul>
              ) : (
                <>
                  <div className="mt-1 text-xl font-semibold tabular-nums">{single === undefined ? "–" : c.format(single)}</div>
                  <div className="h-4 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">{c.sub}</div>
                </>
              )}
              <Sparkline lines={multi ? lines : lines.map((l) => ({ ...l, className: "stroke-sky-600 dark:stroke-sky-400" }))} />
            </div>
          );
        })}
      </div>
    </section>
  );
}

function Swatch({ className }: { className: string }) {
  return (
    <svg width="10" height="4" aria-hidden className="shrink-0">
      <line x1="0" y1="2" x2="10" y2="2" strokeWidth="3" className={className} />
    </svg>
  );
}

// Decorative: values are listed as text above. NaN = no sample that minute, drawn as a gap.
function Sparkline({ lines }: { lines: { id: string; values: number[]; className: string }[] }) {
  const all = lines.flatMap((l) => l.values).filter(Number.isFinite);
  const n = Math.max(0, ...lines.map((l) => l.values.length));
  if (all.length < 2 || n < 2) return <div className="mt-2 h-8 fit:mt-1 fit:h-6" />;
  const max = Math.max(...all);
  const min = Math.min(...all);
  const range = max - min || 1;
  const path = (vs: number[]) =>
    vs
      .map((v, i) => (Number.isFinite(v) ? `${Number.isFinite(vs[i - 1]) ? "L" : "M"}${(i / (n - 1)) * 100},${30 - ((v - min) / range) * 28}` : ""))
      .join("");
  return (
    <svg viewBox="0 0 100 32" preserveAspectRatio="none" className="mt-2 h-8 w-full fit:mt-1 fit:h-6" aria-hidden>
      {lines.map((l) => (
        <path key={l.id} d={path(l.values)} fill="none" strokeWidth={1.5} vectorEffect="non-scaling-stroke" className={l.className} />
      ))}
    </svg>
  );
}
