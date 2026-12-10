import Link from "next/link";
import Form from "next/form";
import { query } from "@/lib/clickhouse";
import { INSTANCE_COL, INSTANCE_STALE_SEC } from "@/lib/scope";
import { serviceSource } from "@/lib/rollups";
import { endSql, setWindow, windowParams, windowWhere, type TimeWindow } from "@/lib/time-window";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { limitsFor, RANK, status, type InstanceStatus as Status } from "../../_dashboard/instances";
import { loadRules } from "../../_dashboard/overview";
import InstanceSelectAll from "./instance-select-all";

type TraceRow = { id: string; n: number; p95: number; e: number; ago: number; span: number };
type MetricRow = { id: string; heap: number; heapLimit: number; cpu: number; hasCpu: number; ago: number };

const TEXT: Record<Status, string> = {
  critical: "text-red-600 dark:text-red-400",
  warning: "text-amber-600 dark:text-amber-400",
  normal: "",
  noData: "opacity-60",
};
const DOT: Record<Status, string> = {
  critical: "bg-red-500",
  warning: "bg-amber-500",
  normal: "bg-emerald-500",
  noData: "bg-zinc-400",
};

// Async Server Component; the service page wraps it in <Suspense>.
export default async function Instances({
  service,
  instances,
  range,
  w,
  locale,
  dict,
}: {
  service: string;
  instances: string[];
  range: string;
  w: TimeWindow;
  locale: Locale;
  dict: Dictionary;
}) {
  const t = dict.service;
  const params = { service, ...windowParams(w) };
  const src = await serviceSource(w);
  // Health is as of the window's end (now for a relative range).
  const end = `toDateTime(${endSql(w)})`;
  const [traces, metrics, limits] = await Promise.all([
    query<TraceRow>(
      `SELECT ${src.instance} AS id, ${src.calls} AS n, ${src.p95Ms} AS p95,
              ${src.errors} AS e, greatest(0, dateDiff('second', ${src.last}, ${end})) AS ago,
              -- TPS over the part of the range the instance existed (a new instance is not diluted).
              dateDiff('second', ${src.first}, ${end}) AS span
       FROM ${src.table}
       WHERE ServiceName = {service:String} AND ${src.where} AND ${windowWhere(w, src.ts)}
       GROUP BY id`,
      params,
    ),
    // Latest heap used/limit and CPU per instance (JVM or Node, same metrics as runtime-metrics.tsx).
    query<MetricRow>(
      `SELECT k AS id,
              argMaxIf(v, ts, m IN ('jvm.memory.used', 'v8js.memory.heap.used')) AS heap,
              argMaxIf(v, ts, m IN ('jvm.memory.limit', 'v8js.memory.heap.space.size')) AS heapLimit,
              argMaxIf(v, ts, m = 'jvm.cpu.recent_utilization') AS cpu,
              countIf(m = 'jvm.cpu.recent_utilization') > 0 AS hasCpu,
              dateDiff('second', max(ts), ${end}) AS ago
       FROM (
         SELECT ${INSTANCE_COL} AS k, MetricName AS m, TimeUnix AS ts, sum(Value) AS v FROM (
           SELECT ResourceAttributes, MetricName, TimeUnix, Value FROM otel_metrics_gauge
           WHERE ServiceName = {service:String} AND ${windowWhere(w, "TimeUnix")}
             AND MetricName IN ('jvm.cpu.recent_utilization', 'v8js.memory.heap.used')
           UNION ALL
           SELECT ResourceAttributes, MetricName, TimeUnix, Value FROM otel_metrics_sum
           WHERE ServiceName = {service:String} AND ${windowWhere(w, "TimeUnix")}
             AND MetricName IN ('jvm.memory.used', 'jvm.memory.limit', 'v8js.memory.heap.space.size')
             AND (MetricName NOT LIKE 'jvm.memory.%' OR Attributes['jvm.memory.type'] = 'heap')
         ) GROUP BY k, m, ts
       ) GROUP BY k`,
      params,
    ),
    // Same per-service thresholds as the dashboard cards and alerts.
    loadRules().then((rules) => limitsFor(rules, service)),
  ]);

  const tById = new Map(traces.map((r) => [r.id, r]));
  const mById = new Map(metrics.map((m) => [m.id, m]));
  // Selected ids without data in the range still get a (no data) row, so submitting keeps them in the group.
  const rows = [...new Set([...tById.keys(), ...mById.keys(), ...instances])]
    .map((id) => {
      const tr = tById.get(id); // a trace row always has n > 0
      const m = mById.get(id);
      const ago = Math.min(tr?.ago ?? Infinity, m?.ago ?? Infinity);
      const err = tr ? (tr.e * 100) / tr.n : null;
      const p95 = tr ? tr.p95 : null;
      return {
        id,
        tps: tr ? tr.n / Math.max(tr.span, 1) : null,
        p95,
        err,
        heap: m && m.heapLimit > 0 ? m.heap / m.heapLimit : null,
        cpu: m?.hasCpu ? m.cpu : null,
        ago,
        status: ago > INSTANCE_STALE_SEC ? ("noData" as const) : status(err ?? 0, p95 ?? 0, limits),
      };
    })
    .sort((a, b) => RANK[a.status] - RANK[b.status] || (b.err ?? 0) - (a.err ?? 0) || (b.p95 ?? 0) - (a.p95 ?? 0) || a.ago - b.ago);

  const path = `/${locale}/services/${encodeURIComponent(service)}`;
  const base = `${path}?${setWindow(new URLSearchParams({ range }), w)}`;
  const n1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const n0 = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const ago = (s: number) =>
    s < 60 ? rtf.format(-s, "second") : s < 3600 ? rtf.format(-Math.round(s / 60), "minute") : rtf.format(-Math.round(s / 3600), "hour");
  const dash = (v: number | null, f: (v: number) => string) => (v === null ? "–" : f(v));
  const th = "px-3 py-2 font-medium text-right";
  const td = "px-3 py-2 text-right tabular-nums";

  return (
    // GET form: checked rows become ?range=..&instance=a&instance=b (none checked = all instances).
    // key: remount on a new group so uncontrolled defaultChecked boxes follow soft navigations.
    <Form key={instances.join("\n")} action={path} scroll={false}>
      <input type="hidden" name="range" value={range} />
      {[...setWindow(new URLSearchParams(), w)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">
          {t.instances} <span className="text-sm font-normal opacity-60">{n0.format(rows.length)}</span>
        </h2>
        <div className="flex items-baseline gap-3">
          {rows.length > 0 && (
            <button type="submit" className="rounded bg-foreground px-3 py-1 text-sm font-medium text-background hover:opacity-90">
              {t.showSelected}
            </button>
          )}
        </div>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm opacity-60">{dict.common.noData}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10">
          <table className="w-full text-sm">
            <thead className="bg-black/5 dark:bg-white/5">
              <tr>
                <th className="w-8 py-2 pl-3">
                  <InstanceSelectAll label={t.selectAllInstances} ids={rows.map((r) => r.id).join("\n")} />
                </th>
                <th className="px-3 py-2 font-medium text-left">{t.status}</th>
                <th className="px-3 py-2 font-medium text-left">{t.instance}</th>
                <th className={th}>{t.tps}</th>
                <th className={th}>{t.p95Ms}</th>
                <th className={th}>{t.errorRate}</th>
                <th className={th}>{t.heapUsage}</th>
                <th className={th}>{t.cpu}</th>
                <th className={th}>{t.lastSeen}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => {
                const selected = instances.includes(r.id);
                return (
                  <tr
                    key={r.id}
                    aria-current={selected ? "true" : undefined}
                    className={`border-t border-black/10 dark:border-white/10 ${selected ? "bg-sky-50 dark:bg-sky-950/40" : ""}`}
                  >
                    <td className="py-2 pl-3">
                      {r.id && (
                        <input
                          type="checkbox"
                          name="instance"
                          value={r.id}
                          defaultChecked={selected}
                          aria-label={t.selectInstance.replace("{id}", r.id)}
                          className="size-4 accent-sky-600"
                        />
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${TEXT[r.status]}`}>
                        <span className={`size-2 rounded-full ${DOT[r.status]}`} aria-hidden />
                        {t.statuses[r.status]}
                      </span>
                    </td>
                    <td className="px-3 py-2 font-mono break-all">
                      {r.id ? (
                        <Link
                          href={`${base}&instance=${encodeURIComponent(r.id)}`}
                          className={`hover:underline ${selected ? "font-semibold" : "text-sky-600 dark:text-sky-400"}`}
                        >
                          {r.id}
                        </Link>
                      ) : (
                        <span className="opacity-60">{t.unknownInstance}</span>
                      )}
                    </td>
                    <td className={td}>{r.status === "noData" ? "–" : dash(r.tps, n1.format)}</td>
                    <td className={`${td} ${r.p95 === null ? "" : TEXT[status(0, r.p95, limits)]}`}>{dash(r.p95, n0.format)}</td>
                    <td className={`${td} ${r.err === null ? "" : TEXT[status(r.err, 0, limits)]}`}>{dash(r.err, (v) => pct.format(v / 100))}</td>
                    <td className={td}>{dash(r.heap, pct.format)}</td>
                    <td className={td}>{dash(r.cpu, pct.format)}</td>
                    <td className={`${td} whitespace-nowrap`}>{Number.isFinite(r.ago) ? ago(r.ago) : "–"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-1 text-xs opacity-60">{t.instancesNote.replace("{sec}", String(INSTANCE_STALE_SEC))}</p>
    </Form>
  );
}
