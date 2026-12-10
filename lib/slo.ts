// SLOs and error budgets: table, form validation, budget / burn-rate math and the SQL over the 1-minute rollup.
// No next/* or "@/" imports so node:test and scripts/db-migrate.ts can load it.
//
// SLIs, both computed from everscope_span_1m (raw spans keep only 72h, windows are 7d / 30d):
// - availability: events = Server requests, bad = StatusCode Error (rollup calls / errors: exact).
// - latency: time-slice SLI. events = minutes with traffic, bad = minutes whose p99 > threshold_ms.
//   The rollup keeps a t-digest per minute, which gives quantiles but not "how many requests were <= t",
//   and adding a count column would mean rebuilding the rollup (schema changes are not applied to an existing
//   table). So latency budgets are in minutes, not requests.
import { exec, query, type Param } from "./clickhouse.ts";
import { ROLLUP_TABLE } from "./rollups.ts";
import { ENDPOINT_ID_SQL } from "./endpoints.ts";

export const SLIS = ["availability", "latency"] as const;
export type Sli = (typeof SLIS)[number];
export const WINDOWS = [7, 30] as const;
export type WindowDays = (typeof WINDOWS)[number];
/** Highest latency target: a latency event is a whole minute, so above this one bad minute alone would page (1h burn >= 14.4, lib/alerts FAST_BURN). */
export const LATENCY_MAX_TARGET = 99.5;

// One row per save; the newest per id wins (argMax on read). Deleting writes a row with deleted = 1.
const SLO_DDL = `
CREATE TABLE IF NOT EXISTS everscope_slos (
  id String, name String, service String, endpoint String, sli LowCardinality(String),
  threshold_ms Float64, target Float64, window_days UInt8, deleted Bool,
  updated DateTime64(3), updated_by String
) ENGINE = ReplacingMergeTree(updated) ORDER BY id`;

let ready = false;
/** Create the SLO table if missing (pages, actions, the alert scheduler and db:migrate call this). */
export async function ensureSloTable(): Promise<void> {
  if (ready) return;
  await exec(SLO_DDL);
  ready = true;
}

export type Slo = {
  id: string; name: string; service: string; endpoint: string; sli: Sli;
  thresholdMs: number; target: number; windowDays: WindowDays;
  /** Endpoint detail page id (lib/endpoints ENDPOINT_ID_SQL), meaningful only with an endpoint. */
  endpointId: string;
  updated: number; updatedBy: string;
};

/** Upper bound on SLOs read (list page, scheduler). */
export const SLO_LIMIT = 500;

// Latest row per id, deleted ones dropped. Optional filters: service, id (both bound params).
const defsSql = (filter: string) => `
SELECT id, argMax(name, updated) AS name, argMax(service, updated) AS service, argMax(endpoint, updated) AS endpoint,
  argMax(sli, updated) AS sli, argMax(threshold_ms, updated) AS threshold_ms, argMax(target, updated) AS target,
  argMax(window_days, updated) AS window_days, argMax(deleted, updated) AS deleted,
  argMax(updated_by, updated) AS updated_by, toUnixTimestamp64Milli(max(updated)) AS changed
FROM everscope_slos
GROUP BY id
HAVING NOT deleted${filter}`;

function filterOf(f: { service?: string; id?: string }): { sql: string; params: Record<string, Param> } {
  let sql = "";
  const params: Record<string, Param> = {};
  if (f.service) {
    sql += " AND service = {service:String}";
    params.service = f.service;
  }
  if (f.id) {
    sql += " AND id = {id:String}";
    params.id = f.id;
  }
  return { sql, params };
}

export function loadSlos(f: { service?: string; id?: string } = {}): Promise<Slo[]> {
  const w = filterOf(f);
  return query<Slo>(
    `SELECT id, name, service, endpoint, sli, threshold_ms AS thresholdMs, target, window_days AS windowDays,
      ${ENDPOINT_ID_SQL} AS endpointId, changed AS updated, updated_by AS updatedBy
    FROM (SELECT *, service AS ServiceName, endpoint AS SpanName FROM (${defsSql(w.sql)}))
    ORDER BY service, name LIMIT ${SLO_LIMIT}`,
    w.params,
  );
}

/**
 * Per SLO and minute: `tot` events and `err` bad events (see the header comment), `reqs` requests.
 * The SLO definitions are joined in, so one query covers every SLO. Params: seconds (how far back) and filterOf()'s.
 */
const perMinute = (filter: string) => `
SELECT id, ts, days, reqs, if(kind = 'latency', 1, reqs) AS tot, if(kind = 'latency', toUInt64(p99 > thr), errs) AS err
FROM (
  SELECT s.id AS id, r.ts AS ts, any(s.sli) AS kind, any(s.threshold_ms) AS thr, any(s.window_days) AS days,
    sum(r.calls) AS reqs, sum(r.errors) AS errs,
    quantilesTDigestMergeIf(0.5, 0.95, 0.99)(r.dur_q, s.sli = 'latency')[3] / 1e6 AS p99 -- availability SLOs skip the digest
  FROM ${ROLLUP_TABLE} AS r
  INNER JOIN (${defsSql(filter)}) AS s ON r.ServiceName = s.service
  -- The IN repeats the join key so the (ServiceName, ts) primary key prunes the scan; the join alone does not.
  WHERE r.ServiceName IN (SELECT service FROM (${defsSql(filter)}))
    AND r.ts >= now() - {seconds:UInt32} AND (s.endpoint = '' OR r.SpanName = s.endpoint)
  GROUP BY id, ts
)`;

/** Events / bad events per SLO over its window, 6h, 1h and 5m (`c5m` = requests in 5m, for the alert min sample). */
export type SloStats = { id: string; n: number; b: number; n6h: number; b6h: number; n1h: number; b1h: number; n5m: number; b5m: number; c5m: number };

/** `seconds` bounds the scan: the longest window for the list page, 1h for the scheduler (window columns then cover 1h only). */
export function statsSql(seconds: number, f: { service?: string; id?: string } = {}) {
  const w = filterOf(f);
  const since = (s: string) => `ts >= now() - ${s}`;
  const pair = (col: string, cond: string) => `sumIf(tot, ${cond}) AS n${col}, sumIf(err, ${cond}) AS b${col}`;
  return {
    sql: `SELECT id, ${pair("", since("days * 86400"))}, ${pair("6h", since("21600"))}, ${pair("1h", since("3600"))},
        ${pair("5m", since("300"))}, sumIf(reqs, ${since("300")}) AS c5m
      FROM (${perMinute(w.sql)})
      GROUP BY id`,
    params: { seconds, ...w.params },
  };
}

/** Burndown buckets for one SLO over its window: events and bad events per `step` seconds, empty buckets filled. */
export function burndownSql(slo: Pick<Slo, "id" | "windowDays">) {
  const seconds = slo.windowDays * 86400;
  const step = slo.windowDays === 7 ? 3600 : 14400; // 168 / 180 points; both divide a day (SLI per day is summed from them)
  const w = filterOf({ id: slo.id });
  return {
    sql: `SELECT intDiv(toUnixTimestamp(ts), {step:UInt32}) * {step:UInt32} AS t, sum(tot) AS n, sum(err) AS b
      FROM (${perMinute(w.sql)})
      GROUP BY t
      ORDER BY t WITH FILL
        FROM intDiv(toUnixTimestamp(now()) - {seconds:UInt32}, {step:UInt32}) * {step:UInt32}
        TO toUnixTimestamp(now()) STEP {step:UInt32}`,
    params: { seconds, step, ...w.params },
  };
}

// --- Budget and burn-rate math (pure) ---

/** Burn rate: how many times faster than "exactly use the budget by the end of the window" bad events arrive. 0 without events. */
export function burnRate(n: number, b: number, target: number): number {
  return n > 0 ? b / n / (1 - target / 100) : 0;
}

export type Budget = {
  /** Good ratio (0..1), null without events. */
  sli: number | null;
  /** Bad events the window allows so far: (1 - target) x events. */
  allowed: number;
  /** allowed - bad; negative once overspent. */
  left: number;
  /** left / allowed (1 without events). */
  remaining: number;
};

export function budget(n: number, b: number, target: number): Budget {
  const allowed = n * (1 - target / 100);
  return { sli: n > 0 ? (n - b) / n : null, allowed, left: allowed - b, remaining: allowed > 0 ? 1 - b / allowed : 1 };
}

/** "At risk" below this share of budget left, or when the 6h burn rate is at least SLOW_BURN (the workbook's ticket tier). */
export const RISK_REMAINING = 0.25;
export const SLOW_BURN = 6;

export type SloStatus = "ok" | "risk" | "exhausted";
export function sloStatus(remaining: number, burn6h: number): SloStatus {
  if (remaining <= 0) return "exhausted";
  return remaining < RISK_REMAINING || burn6h >= SLOW_BURN ? "risk" : "ok";
}

/** Remaining budget (fraction of the window's whole budget) after each bucket, for the burndown chart. */
export function burndown(buckets: { n: number; b: number }[], target: number): number[] {
  const { allowed } = budget(buckets.reduce((s, x) => s + x.n, 0), 0, target);
  let bad = 0;
  return buckets.map((x) => {
    bad += x.b;
    return allowed > 0 ? 1 - bad / allowed : 1;
  });
}

/** Buckets summed per UTC day (bucket times are unix seconds). */
export function perDay(buckets: { t: number; n: number; b: number }[]): { day: number; n: number; b: number }[] {
  const days = new Map<number, { day: number; n: number; b: number }>();
  for (const x of buckets) {
    const day = Math.floor(x.t / 86400) * 86400;
    const d = days.get(day) ?? days.set(day, { day, n: 0, b: 0 }).get(day)!;
    d.n += x.n;
    d.b += x.b;
  }
  return [...days.values()];
}

/** Budget, burn rates and status of one SLO from its stats (none = no traffic). */
export function sloSummary(slo: Pick<Slo, "target">, x?: SloStats) {
  const b = budget(x?.n ?? 0, x?.b ?? 0, slo.target);
  const burn6h = burnRate(x?.n6h ?? 0, x?.b6h ?? 0, slo.target);
  return {
    budget: b,
    burn1h: burnRate(x?.n1h ?? 0, x?.b1h ?? 0, slo.target),
    burn6h,
    burn5m: burnRate(x?.n5m ?? 0, x?.b5m ?? 0, slo.target),
    calls5m: x?.c5m ?? 0,
    status: sloStatus(b.remaining, burn6h),
  };
}

/** Each SLO with its 1h / 5m burn rates for the alert rule; SLOs without stats (no traffic) get zeros. */
export function sloBurns(slos: Slo[], stats: SloStats[]) {
  const by = new Map(stats.map((s) => [s.id, s]));
  return slos.map((s) => {
    const { burn1h, burn5m, calls5m } = sloSummary(s, by.get(s.id));
    return { id: s.id, name: s.name, service: s.service, target: s.target, burn1h, burn5m, calls5m };
  });
}

// --- Form ---

export const SLO_ID = /^[0-9a-f]{16}$/;

export type SloInput = { id?: string; name: string; service: string; endpoint: string; sli: Sli; thresholdMs: number; target: number; windowDays: WindowDays };
export type SloError = "id" | "name" | "service" | "endpoint" | "sli" | "threshold" | "target" | "window";

/** Validate the create / edit form. `id` is absent when creating. The threshold is only read for latency SLOs. */
export function parseSloForm(form: { get(k: string): unknown }): { ok: true; value: SloInput } | { ok: false; error: SloError } {
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v.trim() : "";
  };
  const num = (k: string, min: number, max: number) => {
    const s = str(k);
    const n = Number(s);
    return s && Number.isFinite(n) && n >= min && n <= max ? n : undefined;
  };
  const id = str("id");
  if (id && !SLO_ID.test(id)) return { ok: false, error: "id" };
  const name = str("name");
  if (!name || name.length > 100) return { ok: false, error: "name" };
  const service = str("service");
  if (!service || service.length > 200) return { ok: false, error: "service" };
  const endpoint = str("endpoint");
  if (endpoint.length > 300) return { ok: false, error: "endpoint" };
  const sli = str("sli") as Sli;
  if (!SLIS.includes(sli)) return { ok: false, error: "sli" };
  const thresholdMs = sli === "latency" ? num("threshold", 1, 600_000) : 0;
  if (thresholdMs === undefined) return { ok: false, error: "threshold" };
  const target = num("target", 50, sli === "latency" ? LATENCY_MAX_TARGET : 99.999);
  if (target === undefined) return { ok: false, error: "target" };
  const windowDays = Number(str("window")) as WindowDays;
  if (!WINDOWS.includes(windowDays)) return { ok: false, error: "window" };
  return { ok: true, value: { ...(id && { id }), name, service, endpoint, sli, thresholdMs, target, windowDays } };
}

const INSERT = `INSERT INTO everscope_slos (id, name, service, endpoint, sli, threshold_ms, target, window_days, deleted, updated, updated_by)`;

/** INSERT for a validated form under `id` (new: a fresh random id); `user` is recorded as updated_by. */
export function saveSloSql(v: SloInput, id: string, user: string) {
  return {
    sql: `${INSERT} SELECT {id:String}, {name:String}, {service:String}, {endpoint:String}, {sli:String},
      {threshold:Float64}, {target:Float64}, {window:UInt8}, 0, now64(3), {user:String}`,
    params: { id, name: v.name, service: v.service, endpoint: v.endpoint, sli: v.sli, threshold: v.thresholdMs, target: v.target, window: v.windowDays, user },
  };
}

/** Tombstone row: the newest row wins, so the SLO disappears everywhere. */
export const deleteSloSql = (id: string, user: string) => ({
  sql: `${INSERT} SELECT {id:String}, '', '', '', '', 0, 0, 0, 1, now64(3), {user:String}`,
  params: { id, user },
});
