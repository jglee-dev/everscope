// Alert history page: URL params and the SQL over everscope_alerts (one row per detected state change, sent or not).
// No next/* or "@/" imports so node:test and scripts/db-migrate.ts can load it.
import { parseScope, type Scope } from "./scope.ts";
import type { Param } from "./clickhouse.ts";
import type { Rule } from "./alerts.ts";

export const ALERTS_DDL = `
CREATE TABLE IF NOT EXISTS everscope_alerts (
  ts DateTime64(3), key String, rule LowCardinality(String), service String, instance String,
  state LowCardinality(String), summary String
) ENGINE = MergeTree ORDER BY (key, ts) TTL toDateTime(ts) + INTERVAL 30 DAY`;

export const ALERT_RANGES = { "24h": 86400, "7d": 604800, "30d": 2592000 } as const;
export type AlertRange = keyof typeof ALERT_RANGES;
export const RULES: readonly Rule[] = ["service_critical", "instance_down", "slo_burn", "error_regressed", "anomaly", "ingest_stopped", "disk_low"];
/** Episodes shown at most (newest first); the page says so when it is hit. */
export const EPISODE_LIMIT = 200;
/** "Firing now" rows shown at most; the count reads "100+" when it is hit. */
export const FIRING_LIMIT = 100;

export type AlertParams = Scope & { range: AlertRange; rule?: Rule };

type Source = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pick = <T extends string>(v: unknown, ok: readonly T[]): T | undefined => (ok.includes(v as T) ? (v as T) : undefined);

export function parseAlertParams(sp: Source): AlertParams {
  const { service, instances } = parseScope(sp);
  return {
    service,
    instances: service ? instances : [],
    range: pick(one(sp.range), Object.keys(ALERT_RANGES) as AlertRange[]) ?? "7d",
    rule: pick(one(sp.rule), RULES),
  };
}

/** Query string for an alerts URL; defaults are left out. */
export function alertSearch(p: AlertParams, over: Partial<AlertParams> = {}): string {
  const v = { ...p, ...over };
  const q = new URLSearchParams();
  if (v.range !== "7d") q.set("range", v.range);
  if (v.rule) q.set("rule", v.rule);
  if (v.service) q.set("service", v.service);
  for (const i of v.service ? v.instances : []) q.append("instance", i);
  const s = q.toString();
  return s ? `?${s}` : "";
}

// Episodes = a firing row paired with the next resolved row of the same key, over the whole 30-day TTL so an episode
// that started before the range still has its start. Repeated firing rows (several app replicas) join the open episode;
// resolved rows with no firing before them are dropped. stop = 0: still open. Times are unix ms.
const episodes = (where: string) => `WITH e AS (
  SELECT key, rule, service, instance, state, summary, ts,
    sum(state = 'firing' AND prev != 'firing') OVER (PARTITION BY key ORDER BY ts ROWS UNBOUNDED PRECEDING) AS ep
  FROM (
    SELECT key, rule, service, instance, state, summary, ts,
      lagInFrame(state, 1, 'resolved') OVER (PARTITION BY key ORDER BY ts ROWS BETWEEN 1 PRECEDING AND CURRENT ROW) AS prev
    FROM everscope_alerts
    WHERE ts >= now() - INTERVAL 30 DAY${where}
  )
), episodes AS (
  SELECT key, any(rule) AS rule, any(service) AS service, any(instance) AS instance,
    toUnixTimestamp64Milli(minIf(ts, state = 'firing')) AS start,
    toUnixTimestamp64Milli(minIf(ts, state = 'resolved')) AS stop,
    argMinIf(summary, ts, state = 'firing') AS fired, argMax(summary, ts) AS last
  FROM e WHERE ep > 0 GROUP BY key, ep
)`;

/** Bound WHERE for the scope (it keeps wider alerts: system-wide ones have no service, service-level ones no instance) and optionally the rule. */
function where(p: AlertParams, withRule: boolean): { sql: string; params: Record<string, Param> } {
  let sql = "";
  const params: Record<string, Param> = {};
  if (p.service) {
    sql += " AND service IN ('', {service:String})";
    params.service = p.service;
  }
  if (p.instances.length) {
    sql += " AND (instance = '' OR instance IN {instances:Array(String)})";
    params.instances = p.instances;
  }
  if (withRule && p.rule) {
    sql += " AND rule = {rule:String}";
    params.rule = p.rule;
  }
  return { sql, params };
}

const NOW_MS = "toUnixTimestamp64Milli(now64(3))";
const IN_RANGE = `(stop = 0 OR stop >= ${NOW_MS} - {seconds:UInt32} * 1000)`;

export type Episode = { key: string; rule: Rule; service: string; instance: string; start: number; stop: number; fired: string; last: string; now: number };

/** Episodes overlapping the range (open ones always do), newest first; one extra row tells the page it was capped. */
export function episodesSql(p: AlertParams) {
  const w = where(p, true);
  return {
    sql: `${episodes(w.sql)} SELECT *, ${NOW_MS} AS now FROM episodes WHERE ${IN_RANGE} ORDER BY start DESC LIMIT ${EPISODE_LIMIT + 1}`,
    params: { ...w.params, seconds: ALERT_RANGES[p.range] },
  };
}

/** Open episodes of every rule (the "firing now" list ignores the rule filter and the range); one extra row = capped. */
export function firingSql(p: AlertParams) {
  const w = where(p, false);
  return { sql: `${episodes(w.sql)} SELECT *, ${NOW_MS} AS now FROM episodes WHERE stop = 0 ORDER BY start DESC LIMIT ${FIRING_LIMIT + 1}`, params: w.params };
}

/** Per rule: episodes overlapping the range and their firing time clipped to it (ms). */
export function summarySql(p: AlertParams) {
  const w = where(p, false);
  return {
    sql: `${episodes(w.sql)} SELECT rule, count() AS n, sum(if(stop = 0, ${NOW_MS}, stop) - greatest(start, ${NOW_MS} - {seconds:UInt32} * 1000)) AS ms
      FROM episodes WHERE ${IN_RANGE} GROUP BY rule ORDER BY rule LIMIT 10`,
    params: { ...w.params, seconds: ALERT_RANGES[p.range] },
  };
}
