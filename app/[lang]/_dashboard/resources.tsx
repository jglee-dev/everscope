import Link from "next/link";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { query } from "@/lib/clickhouse";

type T = Dictionary["resources"];
type Level = "ok" | "warn" | "crit";

// Event loop p99 is shown against this budget so it can share the 70% / 90% bar thresholds.
const EVENT_LOOP_BUDGET_S = 0.2;

const METRICS = [
  "jvm.memory.used", "jvm.memory.limit", "jvm.cpu.recent_utilization", "jvm.thread.count",
  "v8js.memory.heap.used", "v8js.memory.heap.space.size", "nodejs.eventloop.delay.p99",
];

// Latest scrape per (service, metric), summing attribute series within that scrape (same metrics/filters as runtime-metrics.tsx).
async function latest() {
  const rows = await query<{ service: string; metric: string; v: number }>(
    `SELECT ServiceName AS service, MetricName AS metric, argMax(v, ts) AS v FROM (
       SELECT ServiceName, MetricName, TimeUnix AS ts, sum(Value) AS v FROM (
         SELECT ServiceName, MetricName, TimeUnix, Value, Attributes FROM otel_metrics_gauge
         WHERE TimeUnix > now() - INTERVAL 5 MINUTE AND MetricName IN {metrics:Array(String)}
         UNION ALL
         SELECT ServiceName, MetricName, TimeUnix, Value, Attributes FROM otel_metrics_sum
         WHERE TimeUnix > now() - INTERVAL 5 MINUTE AND MetricName IN {metrics:Array(String)}
       )
       WHERE MetricName NOT LIKE 'jvm.memory.%' OR Attributes['jvm.memory.type'] = 'heap'
       GROUP BY ServiceName, MetricName, ts
     ) GROUP BY service, metric ORDER BY service`,
    { metrics: `[${METRICS.map((m) => `'${m}'`).join(",")}]` },
  );
  const byService = new Map<string, Record<string, number>>();
  for (const r of rows) (byService.get(r.service) ?? byService.set(r.service, {}).get(r.service)!)[r.metric] = r.v;
  return byService;
}

const level = (ratio: number): Level => (ratio >= 0.9 ? "crit" : ratio >= 0.7 ? "warn" : "ok");

const BAR: Record<Level | "neutral", string> = {
  ok: "bg-emerald-500 dark:bg-emerald-400",
  warn: "bg-amber-500 dark:bg-amber-400",
  crit: "bg-red-500 dark:bg-red-400",
  neutral: "bg-sky-500 dark:bg-sky-400",
};
const TEXT: Record<Level, string> = {
  ok: "text-black/50 dark:text-white/50",
  warn: "text-amber-700 dark:text-amber-400 font-medium",
  crit: "text-red-700 dark:text-red-400 font-semibold",
};

type Cell = { label: string; value: string; ratio?: number; graded?: boolean };
type Row = { service: string; runtime: "jvm" | "node"; cells: Cell[] };

export default async function ResourcesPanel({ locale, t }: { locale: Locale; t: T }) {
  const data = await latest();

  const mbFmt = new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 0 });
  const mb = (bytes: number) => mbFmt.format(bytes / 1024 / 1024);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format;
  const ms = new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", maximumFractionDigits: 1 });
  const int = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format;
  const usage = (used: number, limit?: number) => (limit ? t.ofLimit.replace("{used}", mb(used)).replace("{limit}", mb(limit)) : mb(used));

  const rows = [...data].flatMap(([service, m]): Row[] => {
    if ("jvm.memory.used" in m || "jvm.cpu.recent_utilization" in m) {
      const used = m["jvm.memory.used"], limit = m["jvm.memory.limit"], cpu = m["jvm.cpu.recent_utilization"];
      const cells: Cell[] = [];
      if (used !== undefined) cells.push({ label: t.heap, value: usage(used, limit), ratio: limit ? used / limit : undefined, graded: true });
      if (cpu !== undefined) cells.push({ label: t.cpu, value: pct(cpu), ratio: cpu, graded: true });
      if (m["jvm.thread.count"] !== undefined) cells.push({ label: t.threads, value: int(m["jvm.thread.count"]) });
      return [{ service, runtime: "jvm", cells }];
    }
    if ("v8js.memory.heap.used" in m || "nodejs.eventloop.delay.p99" in m) {
      const used = m["v8js.memory.heap.used"], total = m["v8js.memory.heap.space.size"], p99 = m["nodejs.eventloop.delay.p99"];
      const cells: Cell[] = [];
      // V8 grows its heap lazily, so used/allocated sits near 80% when healthy: show the bar but don't grade it.
      if (used !== undefined) cells.push({ label: t.heapAllocated, value: usage(used, total), ratio: total ? used / total : undefined });
      if (p99 !== undefined) cells.push({ label: t.eventLoop, value: ms.format(p99 * 1000), ratio: p99 / EVENT_LOOP_BUDGET_S, graded: true });
      return [{ service, runtime: "node", cells }];
    }
    return [];
  });

  return (
    <section aria-labelledby="resources-title">
      <div className="mb-3 flex items-baseline gap-2">
        <h2 id="resources-title" className="font-semibold">{t.title}</h2>
        <span className="text-xs text-black/60 dark:text-white/60">{t.subtitle}</span>
      </div>
      {rows.length === 0 ? (
        <p className="py-6 text-center text-sm text-black/60 dark:text-white/60">{t.empty}</p>
      ) : (
        <ul className="divide-y divide-black/10 dark:divide-white/10">
          {rows.map((r) => (
            <li key={r.service} className="space-y-2 py-2.5">
              <div className="flex min-w-0 items-center gap-2">
                <Link href={`/${locale}/services/${encodeURIComponent(r.service)}`} className="truncate text-sm font-medium hover:underline">
                  {r.service}
                </Link>
                <span className="shrink-0 rounded bg-black/5 px-1.5 py-0.5 text-xs text-black/60 dark:bg-white/10 dark:text-white/70">
                  {t.runtimes[r.runtime]}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-3">
                {r.cells.map((c) => (
                  <Meter key={c.label} cell={c} t={t} />
                ))}
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Meter({ cell, t }: { cell: Cell; t: T }) {
  const lv = cell.graded && cell.ratio !== undefined ? level(cell.ratio) : undefined;
  return (
    <div className="min-w-0">
      <div className="truncate text-xs text-black/60 dark:text-white/60">{cell.label}</div>
      <div className="text-xs tabular-nums">
        {cell.value}
        {lv && lv !== "ok" && <span className={`ml-1.5 ${TEXT[lv]}`}>{t.status[lv]}</span>}
      </div>
      {cell.ratio !== undefined && (
        <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-black/5 dark:bg-white/10" aria-hidden="true">
          <div className={`h-full rounded-full ${BAR[lv ?? "neutral"]}`} style={{ width: `${Math.min(100, Math.max(2, cell.ratio * 100))}%` }} />
        </div>
      )}
    </div>
  );
}
