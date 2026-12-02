import Link from "next/link";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { query } from "@/lib/clickhouse";
import { INSTANCE_COL, INSTANCE_STALE_SEC } from "@/lib/scope";

type T = Dictionary["resources"];
type Level = "ok" | "warn" | "crit";

// Event loop p99 is shown against this budget so it can share the 70% / 90% bar thresholds.
const EVENT_LOOP_BUDGET_S = 0.2;

const METRICS = [
  "jvm.memory.used", "jvm.memory.limit", "jvm.cpu.recent_utilization", "jvm.thread.count",
  "v8js.memory.heap.used", "v8js.memory.heap.space.size", "nodejs.eventloop.delay.p99",
];

// Metric exporters default to a 60s interval (traces arrive continuously), so allow one missed export before "no data".
const STALE_SEC = 2 * INSTANCE_STALE_SEC;

// Latest export per (service, instance, metric), summing attribute series within that export (same metrics/filters as
// runtime-metrics.tsx). Never summed across instances: heap/CPU of two processes added together means nothing.
async function latest() {
  const rows = await query<{ service: string; instance: string; metric: string; v: number; ago: number }>(
    `SELECT ServiceName AS service, instance, MetricName AS metric, argMax(v, ts) AS v, dateDiff('second', max(ts), now()) AS ago FROM (
       SELECT ServiceName, instance, MetricName, TimeUnix AS ts, sum(Value) AS v FROM (
         SELECT ServiceName, ${INSTANCE_COL} AS instance, MetricName, TimeUnix, Value, Attributes FROM otel_metrics_gauge
         WHERE TimeUnix > now() - INTERVAL 5 MINUTE AND MetricName IN {metrics:Array(String)}
         UNION ALL
         SELECT ServiceName, ${INSTANCE_COL} AS instance, MetricName, TimeUnix, Value, Attributes FROM otel_metrics_sum
         WHERE TimeUnix > now() - INTERVAL 5 MINUTE AND MetricName IN {metrics:Array(String)}
       )
       WHERE MetricName NOT LIKE 'jvm.memory.%' OR Attributes['jvm.memory.type'] = 'heap'
       GROUP BY ServiceName, instance, MetricName, ts
     ) GROUP BY service, instance, metric ORDER BY service, instance`,
    { metrics: `[${METRICS.map((m) => `'${m}'`).join(",")}]` },
  );
  const byInstance = new Map<string, { service: string; instance: string; ago: number; m: Record<string, number> }>();
  for (const r of rows) {
    const key = `${r.service}\0${r.instance}`;
    const e = byInstance.get(key) ?? byInstance.set(key, { service: r.service, instance: r.instance, ago: r.ago, m: {} }).get(key)!;
    e.m[r.metric] = r.v;
    e.ago = Math.min(e.ago, r.ago);
  }
  return [...byInstance.values()];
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

type Cell = { label: string; value: string; ratio?: number; graded?: boolean; unit?: "bytes" };
type Row = { service: string; instance: string; stale: boolean; runtime: "jvm" | "node"; cells: Cell[] };

export default async function ResourcesPanel({ locale, t }: { locale: Locale; t: T }) {
  const data = await latest();

  const mbFmt = new Intl.NumberFormat(locale, { style: "unit", unit: "megabyte", maximumFractionDigits: 0 });
  const mb = (bytes: number) => mbFmt.format(bytes / 1024 / 1024);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format;
  const ms = new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", maximumFractionDigits: 1 });
  const int = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format;
  const usage = (used: number, limit?: number) => (limit ? t.ofLimit.replace("{used}", mb(used)).replace("{limit}", mb(limit)) : mb(used));

  const rows = data.flatMap(({ service, instance, ago, m }): Row[] => {
    const base = { service, instance, stale: ago > STALE_SEC };
    if ("jvm.memory.used" in m || "jvm.cpu.recent_utilization" in m) {
      const used = m["jvm.memory.used"], limit = m["jvm.memory.limit"], cpu = m["jvm.cpu.recent_utilization"];
      const cells: Cell[] = [];
      if (used !== undefined) cells.push({ label: t.heap, value: usage(used, limit), ratio: limit ? used / limit : undefined, graded: true, unit: "bytes" });
      if (cpu !== undefined) cells.push({ label: t.cpu, value: pct(cpu), ratio: cpu, graded: true });
      if (m["jvm.thread.count"] !== undefined) cells.push({ label: t.threads, value: int(m["jvm.thread.count"]) });
      return [{ ...base, runtime: "jvm", cells }];
    }
    if ("v8js.memory.heap.used" in m || "nodejs.eventloop.delay.p99" in m) {
      const used = m["v8js.memory.heap.used"], total = m["v8js.memory.heap.space.size"], p99 = m["nodejs.eventloop.delay.p99"];
      const cells: Cell[] = [];
      // V8 grows its heap lazily, so used/allocated sits near 80% when healthy: show the bar but don't grade it.
      if (used !== undefined) cells.push({ label: t.heapAllocated, value: usage(used, total), ratio: total ? used / total : undefined, unit: "bytes" });
      if (p99 !== undefined) cells.push({ label: t.eventLoop, value: ms.format(p99 * 1000), ratio: p99 / EVENT_LOOP_BUDGET_S, graded: true });
      return [{ ...base, runtime: "node", cells }];
    }
    return [];
  });

  // Worst service first (then worst instance within it), so the cap below only ever hides the calmest rows.
  const worst = (r: Row) => (r.stale ? RANK.warn : Math.max(0, ...r.cells.map((c) => (c.graded && c.ratio !== undefined ? RANK[level(c.ratio)] : 0))));
  const groups = [...Map.groupBy(rows, (r) => r.service)]
    .map(([service, insts]) => ({ service, insts: insts.sort((a, b) => worst(b) - worst(a)) }))
    .sort((a, b) => worst(b.insts[0]) - worst(a.insts[0]) || a.service.localeCompare(b.service));
  const kept = new Set(groups.flatMap((g) => g.insts).slice(0, SHOWN_ROWS));
  const shown = groups.map((g) => ({ ...g, insts: g.insts.filter((r) => kept.has(r)) })).filter((g) => g.insts.length);
  const hidden = rows.length - kept.size;

  return (
    <section aria-labelledby="resources-title" className="flex min-h-0 flex-col">
      <div className="mb-0.5 flex flex-wrap items-baseline gap-x-2">
        <h2 id="resources-title" className="text-sm font-semibold">{t.title}</h2>
        <span className="text-xs text-black/60 dark:text-white/60">{t.subtitle}</span>
      </div>
      {rows.length === 0 ? (
        <p className="py-4 text-center text-sm text-black/60 dark:text-white/60">{t.empty}</p>
      ) : (
        <ul className="min-h-0 space-y-1 overflow-y-auto">
          {shown.map(({ service, insts }) => {
            // Column labels in first-seen order; an instance missing a metric leaves its cell empty.
            const labels = [...new Set(insts.flatMap((r) => r.cells.map((c) => c.label)))];
            return (
              <li key={service}>
                <table className="w-full table-fixed text-xs">
                  <caption className="text-left">
                    <span className="flex min-w-0 items-center gap-2">
                      <Link href={`/${locale}/services/${encodeURIComponent(service)}`} className="truncate text-sm font-medium hover:underline">
                        {service}
                      </Link>
                      <span className="shrink-0 rounded bg-black/5 px-1.5 text-xs text-black/60 dark:bg-white/10 dark:text-white/70">
                        {t.runtimes[insts[0].runtime]}
                      </span>
                    </span>
                  </caption>
                  <thead className="text-left text-[11px] text-black/60 dark:text-white/60">
                    <tr>
                      <th scope="col" className="w-[38%] py-0.5 pr-2 font-normal">{t.instance}</th>
                      {labels.map((l) => (
                        <th key={l} scope="col" className="truncate py-0.5 pr-2 font-normal" title={l}>{l}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {insts.map((r) => (
                      <tr key={r.instance} className={`border-t border-black/5 dark:border-white/10 ${r.stale ? "opacity-50" : ""}`}>
                        <th scope="row" className="truncate py-0.5 pr-2 text-left font-mono font-normal">
                          <Link
                            href={`/${locale}/services/${encodeURIComponent(service)}?instance=${encodeURIComponent(r.instance)}`}
                            title={r.instance}
                            className="hover:underline"
                          >
                            {r.instance || t.unknownInstance}
                          </Link>
                        </th>
                        {r.stale ? (
                          <td colSpan={labels.length} className="py-0.5 text-black/60 dark:text-white/60">{t.noData}</td>
                        ) : (
                          labels.map((l) => {
                            const c = r.cells.find((c) => c.label === l);
                            return <td key={l} className="py-0.5 pr-2 align-top">{c && <Meter cell={c} t={t} pct={pct} />}</td>;
                          })
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </li>
            );
          })}
        </ul>
      )}
      {hidden > 0 && <p className="mt-1 text-xs opacity-60">{t.more.replace("{n}", String(hidden))}</p>}
    </section>
  );
}

// shortcut: capped at a screenful of rows; each service page shows its instances' full runtime metrics.
const SHOWN_ROWS = 12;
const RANK: Record<Level, number> = { ok: 0, warn: 1, crit: 2 };

/** Compact meter for a table cell: the share (or plain value) with its grade, then a bar. Exact usage is in the tooltip. */
function Meter({ cell, t, pct }: { cell: Cell; t: T; pct: (n: number) => string }) {
  const lv = cell.graded && cell.ratio !== undefined ? level(cell.ratio) : undefined;
  // Bytes are long ("512 MB / 1,024 MB"): show the share and keep the exact numbers for the tooltip and screen readers.
  const short = cell.unit === "bytes" && cell.ratio !== undefined ? pct(cell.ratio) : cell.value;
  return (
    <div className="min-w-0" title={cell.value}>
      <div className="truncate tabular-nums">
        <span aria-hidden={short !== cell.value || undefined}>{short}</span>
        {short !== cell.value && <span className="sr-only">{cell.value}</span>}
        {lv && lv !== "ok" && <span className={`ml-1 ${TEXT[lv]}`}>{t.status[lv]}</span>}
      </div>
      {cell.ratio !== undefined && (
        <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-black/5 dark:bg-white/10" aria-hidden="true">
          <div className={`h-full rounded-full ${BAR[lv ?? "neutral"]}`} style={{ width: `${Math.min(100, Math.max(2, cell.ratio * 100))}%` }} />
        </div>
      )}
    </div>
  );
}
