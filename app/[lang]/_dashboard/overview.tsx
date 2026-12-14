import { cache } from "react";
import Link from "next/link";
import { query } from "@/lib/clickhouse";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { INSTANCE_COL } from "@/lib/scope";
import { ensureAlertTables, loadRuleRows, toSettings } from "@/lib/alert-rules";
import type { RuleSettings } from "@/lib/alerts";
import { AnomalyChips, loadBaselines } from "./anomaly";
import { cardStatus, instanceStatus, limitsFor, RANK, status, type InstanceRow, type InstanceStatus, type Status } from "./instances";

type Props = { locale: Locale; t: Dictionary["services"]; common: Dictionary["common"] };

// Per-service + overall (total = 1) stats for the current 5 min and the 5 min before it.
// null = no spans in that window. Windows lag 10s: spans arrive only after they finish (plus exporter batching).
type Row = {
  name: string;
  total: number;
  n: number; pn: number;
  avg: number | null; pavg: number | null;
  p95: number | null; pp95: number | null;
  e: number; pe: number;
};
type Bucket = { name: string; ago: number; c: number };

const WINDOW = 300;
const BUCKETS = 30; // 10s buckets over 5 minutes

// Shared by the KPI tiles and the health cards: one round trip per render.
const loadStats = cache(() =>
  query<Row>(`
    WITH Timestamp >= now() - ${WINDOW + 10} AS cur
    SELECT ServiceName AS name, grouping(ServiceName) AS total,
      countIf(cur) AS n, countIf(NOT cur) AS pn,
      avgIf(Duration, cur) / 1e6 AS avg, avgIf(Duration, NOT cur) / 1e6 AS pavg,
      quantileIf(0.95)(Duration, cur) / 1e6 AS p95, quantileIf(0.95)(Duration, NOT cur) / 1e6 AS pp95,
      countIf(cur AND StatusCode = 'Error') AS e, countIf(NOT cur AND StatusCode = 'Error') AS pe
    FROM otel_traces
    WHERE Timestamp >= now() - ${2 * WINDOW + 10} AND Timestamp < now() - 10 AND SpanKind = 'Server'
    GROUP BY GROUPING SETS ((ServiceName), ())`),
);

// Per-service thresholds from the alert rules, once per request; also used by the topology and service pages.
// Colours are cosmetic: if the rules can't be read (no DDL rights, transient error), fall back to the defaults.
export const loadRules = cache(async () => {
  try {
    await ensureAlertTables(); // a fresh DB has no rules table yet
    return toSettings(await loadRuleRows());
  } catch (e) {
    console.error("alert rules unavailable, using default thresholds", e);
    return new Map<string, RuleSettings>();
  }
});

// Per-instance stats for the last `seconds` (default: the dashboard's 5 min); `ago` = seconds since the instance's last span (stale -> "no data").
// Also used by the topology page.
export const loadInstances = cache(async (seconds: number = WINDOW) => {
  const [rows, rules] = await Promise.all([
    query<InstanceRow>(`
    SELECT ServiceName AS service, ${INSTANCE_COL} AS id, count() AS n, countIf(StatusCode = 'Error') AS e,
      quantile(0.95)(Duration) / 1e6 AS p95, dateDiff('second', max(Timestamp), now()) AS ago
    FROM otel_traces
    WHERE Timestamp >= now() - {seconds:UInt32} - 10 AND Timestamp < now() - 10 AND SpanKind = 'Server' AND id != ''
    GROUP BY service, id`, { seconds }),
    loadRules(),
  ]);
  return rows.map((r) => ({ ...r, status: instanceStatus(r, limitsFor(rules, r.service)) }));
});

const TEXT: Record<InstanceStatus, string> = {
  normal: "",
  noData: "text-black/50 dark:text-white/50",
  warning: "text-amber-600 dark:text-amber-400",
  critical: "text-red-600 dark:text-red-400",
};
const DOT: Record<InstanceStatus, string> = {
  noData: "bg-black/25 dark:bg-white/30",
  normal: "bg-emerald-500",
  warning: "bg-amber-500",
  critical: "bg-red-500",
};
const TILE: Record<Status, string> = {
  normal: "border-black/10 dark:border-white/10",
  warning: "border-amber-400 bg-amber-50 dark:border-amber-500/60 dark:bg-amber-950/30",
  critical: "border-red-400 bg-red-50 dark:border-red-500/60 dark:bg-red-950/30",
};

const errPct = (e: number, n: number) => (n ? (e * 100) / n : 0);

export async function KpiTiles({ locale, t, common }: Props) {
  const [rows, instances] = await Promise.all([loadStats(), loadInstances()]);
  const all = rows.find((r) => r.total);
  if (!all || all.n === 0) return <p className="py-4 text-center text-sm opacity-60">{common.noData}</p>;

  const err = errPct(all.e, all.n);
  const perr = all.pn ? errPct(all.pe, all.pn) : null;
  const n0 = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const n1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });

  const tiles: { label: string; value: string; cur: number; prev: number | null; status?: Status }[] = [
    { label: t.kpi.tps, value: n1.format(all.n / WINDOW), cur: all.n, prev: all.pn || null },
    { label: t.kpi.avg, value: n0.format(all.avg ?? 0), cur: all.avg ?? 0, prev: all.pavg },
    // Fleet-wide p95 / error rate are not any one service's: they keep the global defaults (the instance tile grades per service).
    { label: t.kpi.p95, value: n0.format(all.p95 ?? 0), cur: all.p95 ?? 0, prev: all.pp95, status: status(0, all.p95 ?? 0) },
    { label: t.kpi.errorRate, value: pct.format(err / 100), cur: err, prev: perr, status: status(err, 0) },
    { label: t.kpi.errors, value: n0.format(all.e), cur: all.e, prev: all.pn ? all.pe : null },
    {
      label: t.kpi.instances,
      // Stale (replaced/stopped) instances are not part of the fleet any more.
      value: `${n0.format(instances.filter((i) => i.status === "normal").length)}/${n0.format(instances.filter((i) => i.status !== "noData").length)}`,
      // A % change of a small count is noise; the health cards name the instance that is down or failing.
      cur: 0,
      prev: null,
      status: cardStatus("normal", instances).status,
    },
  ];

  return (
    <ul aria-label={t.kpi.label} className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
      {tiles.map((k) => {
        const s = k.status ?? "normal";
        return (
          <li key={k.label} className={`min-w-0 rounded-lg border px-2.5 py-1.5 ${TILE[s]}`}>
            <div className="flex items-baseline justify-between gap-1.5 text-[11px] leading-4">
              <span className="truncate opacity-70" title={k.label}>{k.label}</span>
              {s !== "normal" && <span className={`shrink-0 font-semibold ${TEXT[s]}`}>{t.status[s]}</span>}
            </div>
            <div className="flex items-baseline justify-between gap-2">
              <span className={`text-xl leading-7 font-semibold tabular-nums ${TEXT[s]}`}>{k.value}</span>
              <Delta cur={k.cur} prev={k.prev} locale={locale} t={t} />
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function Delta({ cur, prev, locale, t }: { cur: number; prev: number | null; locale: Locale; t: Props["t"] }) {
  // No baseline window, or 0 -> 0: nothing to compare.
  if (prev === null || (prev === 0 && cur === 0)) return null;
  const f = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0 });
  const text = prev === 0 ? t.new : f.format(Math.abs(cur - prev) / prev);
  return (
    <span className="shrink-0 text-xs tabular-nums opacity-60" title={t.vsPrev}>
      {cur >= prev ? "▲" : "▼"} {text} <span className="sr-only">{t.vsPrev}</span>
    </span>
  );
}

export async function HealthCards({ locale, t, common, anomaly }: Props & { anomaly: Dictionary["anomaly"] }) {
  const [rows, instances, rules, buckets, baselines] = await Promise.all([
    loadStats(),
    loadInstances(),
    loadRules(),
    // Bucket index relative to ClickHouse's now() so app/DB clock skew can't shift the sparkline.
    query<Bucket>(`
      SELECT ServiceName AS name, least(intDiv(dateDiff('second', Timestamp, now() - 10), 10), ${BUCKETS - 1}) AS ago, count() AS c
      FROM otel_traces
      WHERE Timestamp >= now() - ${BUCKETS * 10 + 10} AND Timestamp < now() - 10 AND SpanKind = 'Server'
      GROUP BY name, ago`),
    // Same 5 minutes (whole minutes of the rollup) vs the same time 1-3 weeks ago.
    loadBaselines({ seconds: WINDOW }),
  ]);

  const cards = rows
    // Keep services that were busy in the previous window but are silent now: that is an outage, not "nothing to show".
    .filter((r) => !r.total && (r.n || r.pn))
    .map((r) => {
      const err = errPct(r.e, r.n);
      const p95 = r.n ? (r.p95 ?? 0) : 0;
      const silent = r.n === 0;
      const insts = instances
        .filter((i) => i.service === r.name)
        .sort((a, b) => RANK[a.status] - RANK[b.status] || a.id.localeCompare(b.id));
      const limits = limitsFor(rules, r.name);
      const card = cardStatus(silent ? "critical" : status(err, p95, limits), insts);
      return { name: r.name, tps: r.n / WINDOW, p95, err, silent, insts, limits, ...card };
    })
    .sort((a, b) => RANK[a.status] - RANK[b.status] || b.err - a.err || b.p95 - a.p95);
  if (cards.length === 0) return <p className="py-4 text-center text-sm opacity-60">{common.noData}</p>;

  const series = new Map<string, number[]>();
  for (const b of buckets) {
    const s = series.get(b.name) ?? series.set(b.name, Array(BUCKETS).fill(0)).get(b.name)!;
    s[BUCKETS - 1 - b.ago] = b.c / 10;
  }
  const n0 = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const n1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });

  // Worst first, so whatever the cap cuts is the healthiest.
  return (
    <section aria-labelledby="health-title" className="flex min-h-0 flex-col">
      <h2 id="health-title" className="mb-0.5 text-sm font-semibold">{t.health}</h2>
      <ul className="-mx-1 min-h-0 space-y-1 overflow-y-auto px-1">
        {cards.slice(0, SHOWN_SERVICES).map((c) => (
          <li key={c.name} className={`rounded-md border px-2 py-0.5 ${TILE[c.status]}`}>
            <div className="flex min-w-0 items-center gap-1.5 text-sm">
              <span className={`size-2 shrink-0 rounded-full ${DOT[c.status]}`} aria-hidden />
              <Link href={`/${locale}/services/${encodeURIComponent(c.name)}`} className="min-w-0 truncate font-medium hover:underline">
                {c.name}
              </Link>
              {c.insts.length > 0 && <Instances locale={locale} t={t} service={c.name} insts={c.insts} />}
              <AnomalyChips b={baselines.get(c.name)} locale={locale} t={anomaly} />
              {/* The culprit instance gets its own full-width line below; long pod ids would be cut here. */}
              {(c.silent || !c.culprit) && (
                <span className={`ml-auto shrink-0 text-xs font-medium ${TEXT[c.status]}`}>{c.silent ? t.noTraffic : t.status[c.status]}</span>
              )}
            </div>
            {!c.silent && c.culprit && (
              <p className={`truncate text-xs leading-tight font-medium ${TEXT[c.status]}`} title={c.culprit}>
                {t.instanceIs.replace("{instance}", c.culprit).replace("{status}", t.status[c.status])}
              </p>
            )}
            <div className="flex items-center gap-3 text-xs">
              <dl className="flex gap-3">
                <Stat label={t.tps} value={n1.format(c.tps)} />
                <Stat label={t.p95} value={`${n0.format(c.p95)} ${common.ms}`} warn={TEXT[status(0, c.p95, c.limits)]} />
                <Stat label={t.errorRate} value={pct.format(c.err / 100)} warn={TEXT[status(c.err, 0, c.limits)]} />
              </dl>
              <Sparkline values={series.get(c.name) ?? Array(BUCKETS).fill(0)} />
            </div>
          </li>
        ))}
      </ul>
      {cards.length > SHOWN_SERVICES && (
        <p className="mt-1 text-xs opacity-60" title={cards.slice(SHOWN_SERVICES).map((c) => c.name).join(", ")}>{t.moreServices.replace("{n}", String(cards.length - SHOWN_SERVICES))}</p>
      )}
    </section>
  );
}

// shortcut: both lists are capped (worst first); the header selector and service pages list everything.
const SHOWN_SERVICES = 8;
const SHOWN = 6;

/** One dot per instance (worst first), each linking to that instance; the full list is on the service page. */
function Instances({ locale, t, service, insts }: Pick<Props, "locale" | "t"> & { service: string; insts: (InstanceRow & { status: InstanceStatus })[] }) {
  const healthy = insts.filter((i) => i.status === "normal").length;
  const count = t.instanceCount.replace("{healthy}", String(healthy)).replace("{total}", String(insts.filter((i) => i.status !== "noData").length));
  return (
    <ul aria-label={count} title={count} className="flex shrink-0 items-center gap-0.5">
      {insts.slice(0, SHOWN).map((i) => (
        <li key={i.id} className="flex">
          <Link
            href={`/${locale}/services/${encodeURIComponent(service)}?instance=${encodeURIComponent(i.id)}`}
            title={`${i.id}: ${t.status[i.status]}`}
            aria-label={`${i.id}: ${t.status[i.status]}`}
            className="flex size-4 items-center justify-center rounded hover:bg-black/10 dark:hover:bg-white/15"
          >
            <span className={`size-2 rounded-full ${DOT[i.status]}`} />
          </Link>
        </li>
      ))}
      {insts.length > SHOWN && <li className="text-xs opacity-60">{t.moreInstances.replace("{n}", String(insts.length - SHOWN))}</li>}
    </ul>
  );
}

function Stat({ label, value, warn = "" }: { label: string; value: string; warn?: string }) {
  return (
    <div className="flex shrink-0 items-baseline gap-1">
      <dt className="opacity-60">{label}</dt>
      <dd className={`font-semibold tabular-nums ${warn}`}>{value}</dd>
    </div>
  );
}

// Decorative: the card already states the TPS value.
function Sparkline({ values }: { values: number[] }) {
  const w = 200, h = 32;
  const max = Math.max(...values, 0.0001);
  const points = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - (v / max) * (h - 4)}`).join(" ");
  return (
    <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden
      className="h-4 min-w-6 flex-1 text-sky-600 dark:text-sky-400">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
    </svg>
  );
}
