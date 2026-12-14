// "Vs usual": each service's current window against the same window 1, 2 and 3 weeks back (per-minute rollups),
// flagging large deviations that stay under the fixed alert thresholds. Used by the dashboard, the service page and the
// anomaly alert. No next/* or "@/" imports so node:test can load it.
import { ROLLUP_TABLE } from "./rollups.ts";
import * as dict from "../i18n/anomaly.ts";

export const WEEK = 7 * 86400;
/** Weeks back that can form the baseline. */
export const BASELINE_WEEKS = [1, 2, 3] as const;
/** Calls a window needs to count: a baseline week to qualify, the current window to be judged (except a traffic drop). */
export const MIN_CALLS = 50;
// Deviation rules (current vs the baseline median).
export const LATENCY_RATIO = 2; // p95 at least 2x usual ...
export const LATENCY_MIN_MS = 100; // ... and at least +100 ms
export const ERROR_PP = 5; // error rate at least +5 percentage points ...
export const ERROR_RATIO = 3; // ... and at least 3x usual,
export const ERROR_FLOOR_PCT = 0.5; // a usual rate under 0.5% counting as 0.5% for the ratio
export const DROP_RATIO = 0.5; // calls/min at most half of usual,
export const DROP_MIN_CPM = 1; // when usual is at least 1 call/min
export const SPIKE_RATIO = 3; // calls/min at least 3x usual
/** Fill a text's {w0}/{w1} with the first and last baseline week. */
export const weekRange = (s: string) => s.replace("{w0}", String(BASELINE_WEEKS[0])).replace("{w1}", String(BASELINE_WEEKS[BASELINE_WEEKS.length - 1]));
/** The rule text (i18n/alerts.ts anomalyRule) with this module's thresholds. */
export const ruleText = (s: string) =>
  weekRange(s)
    .replace("{lr}", String(LATENCY_RATIO)).replace("{lm}", String(LATENCY_MIN_MS))
    .replace("{ep}", String(ERROR_PP)).replace("{er}", String(ERROR_RATIO))
    .replace("{d}", String(DROP_RATIO * 100)).replace("{s}", String(SPIKE_RATIO));

export type Kind = "latency" | "errors" | "drop" | "spike";
/** One rollup row per service and week offset (0 = the current window). */
export type AnomalyRow = { service: string; wk: number; calls: number; errors: number; p95: number };
export type Metrics = { calls: number; cpm: number; errPct: number; p95: number };
export type Anomaly = { kind: Kind; cur: number; base: number };
/** `baseline` is undefined (and `anomalies` empty) when no week back had MIN_CALLS: "no baseline". */
export type ServiceBaseline = { service: string; current: Metrics; baseline?: Metrics; weeks: number[]; anomalies: Anomaly[] };

/**
 * Current window and the same window 1-3 weeks back, every service (or one) in one rollup query.
 * Relative windows end at the last whole minute at least 10s ago (late spans; rollup minutes are whole), by ClickHouse's clock;
 * absolute ones at `to`, capped the same way. Week offset of a row: its minute lies in (e - (k+1)W, e - kW], so k = intDiv(e - ts - 1, W) (len <= W).
 */
export function anomalySql(w: { seconds: number; absolute?: boolean; to?: number }, service?: string) {
  const last = "intDiv(toUnixTimestamp(now()) - 10, 60) * 60";
  // Absolute windows ending at now (chart zoom allows to <= now + 60s) are capped too: an unfinished minute would read as a drop.
  const end = w.absolute ? `least({to:UInt32}, ${last})` : last;
  const ranges = [0, ...BASELINE_WEEKS]
    .map((k) => `(ts >= toDateTime(e - len - ${k * WEEK}) AND ts < toDateTime(e - ${k * WEEK}))`)
    .join(" OR ");
  return {
    sql: `WITH ${end} AS e, least({seconds:UInt32}, ${WEEK}) AS len
SELECT ServiceName AS service, intDiv(e - toUnixTimestamp(ts) - 1, ${WEEK}) AS wk,
  sum(calls) AS calls, sum(errors) AS errors, quantilesTDigestMerge(0.5, 0.95, 0.99)(dur_q)[2] / 1e6 AS p95
FROM ${ROLLUP_TABLE}
WHERE (${ranges})${service ? " AND ServiceName = {service:String}" : ""}
GROUP BY service, wk
ORDER BY service, wk
LIMIT 4000`,
    params: { seconds: w.seconds, ...(w.absolute && { to: w.to }), ...(service && { service }) },
  };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};

/** The deviation rules, current vs baseline. */
export function compare(cur: Metrics, base: Metrics): Anomaly[] {
  const out: Anomaly[] = [];
  const judged = cur.calls >= MIN_CALLS;
  if (judged && cur.p95 >= LATENCY_RATIO * base.p95 && cur.p95 - base.p95 >= LATENCY_MIN_MS) out.push({ kind: "latency", cur: cur.p95, base: base.p95 });
  if (judged && cur.errPct >= base.errPct + ERROR_PP && cur.errPct >= ERROR_RATIO * Math.max(base.errPct, ERROR_FLOOR_PCT))
    out.push({ kind: "errors", cur: cur.errPct, base: base.errPct });
  // A drop needs no current sample: a service gone quiet is the point.
  if (base.cpm >= DROP_MIN_CPM && cur.cpm <= DROP_RATIO * base.cpm) out.push({ kind: "drop", cur: cur.cpm, base: base.cpm });
  if (judged && cur.cpm >= SPIKE_RATIO * base.cpm) out.push({ kind: "spike", cur: cur.cpm, base: base.cpm });
  return out;
}

/** Rows of anomalySql over a `seconds` window -> per service: current, baseline (median per metric over qualifying weeks), anomalies. */
export function detect(rows: AnomalyRow[], seconds: number): ServiceBaseline[] {
  const minutes = Math.max(1, Math.min(seconds, WEEK) / 60);
  const metrics = (r?: AnomalyRow): Metrics => ({
    calls: r?.calls ?? 0,
    cpm: (r?.calls ?? 0) / minutes,
    errPct: r?.calls ? (r.errors * 100) / r.calls : 0,
    p95: r?.p95 ?? 0,
  });
  return [...new Set(rows.map((r) => r.service))].sort().map((service) => {
    const mine = rows.filter((r) => r.service === service);
    const current = metrics(mine.find((r) => r.wk === 0));
    const used = mine.filter((r) => r.wk > 0 && r.calls >= MIN_CALLS).sort((a, b) => a.wk - b.wk);
    const weeks = used.map((r) => r.wk);
    const past = used.map(metrics);
    if (!past.length) return { service, current, weeks, anomalies: [] };
    const pick = (k: keyof Metrics) => median(past.map((m) => m[k]));
    const baseline: Metrics = { calls: pick("calls"), cpm: pick("cpm"), errPct: pick("errPct"), p95: pick("p95") };
    return { service, current, baseline, weeks, anomalies: compare(current, baseline) };
  });
}

/** Chip text ("p95 3.1× usual"), the metric's label and values ("now 312 ms, usual 101 ms"), and both as one tooltip line. */
export function describe(a: Anomaly, locale: "ko" | "en") {
  const t = dict[locale];
  const n0 = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const n1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const value = (v: number) => (a.kind === "latency" ? `${n0.format(v)} ms` : a.kind === "errors" ? `${n1.format(v)}%` : t.perMin.replace("{v}", n1.format(v)));
  const chip = t.chip[a.kind]
    .replace("{x}", n1.format(a.base ? a.cur / a.base : 0))
    .replace("{d}", n1.format(a.cur - a.base))
    .replace("{p}", n0.format(a.base ? (1 - a.cur / a.base) * 100 : 0));
  const label = t.kinds[a.kind];
  const values = t.values.replace("{cur}", value(a.cur)).replace("{base}", value(a.base));
  return { chip, label, values, detail: `${label}: ${values}` };
}

/** "Usual = median of the same time 1, 2 week(s) ago ...". */
export const weeksNote = (weeks: number[], locale: "ko" | "en") => dict[locale].weeks.replace("{weeks}", weeks.join(dict[locale].weekSep));
