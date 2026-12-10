// Active service: in-flight requests reported by the everscope JVM agent extension (samples/otel-active-extension).
// Every few seconds each instance logs one record per running SERVER span (Body 'everscope.active'); a snapshot's
// records share one Timestamp, and an idle instance logs one record without trace_id (total = 0).
// No next/* or "@/" imports so node:test can load it.
import { INSTANCE_COL } from "./scope.ts";
import { ENDPOINT_ID_SQL } from "./endpoints.ts";

export const ACTIVE_BODY = "everscope.active";
/** Snapshots older than this are ignored (the instance stopped reporting). Default interval is 5 s. */
export const ACTIVE_LOOKBACK_SEC = 15;
/** Row cap for one query (the extension sends at most 200 per instance per snapshot). */
export const ACTIVE_LIMIT = 2000;

export type Level = "normal" | "warning" | "critical";
/** Elapsed-time buckets, Jennifer-style: under 3 s normal, 3-8 s warning, 8 s+ critical. `min` in ms. */
export const BUCKETS = [
  { key: "0-1s", min: 0, level: "normal" },
  { key: "1-3s", min: 1000, level: "normal" },
  { key: "3-8s", min: 3000, level: "warning" },
  { key: "8s+", min: 8000, level: "critical" },
] as const satisfies readonly { key: string; min: number; level: Level }[];

export function bucketIndex(ms: number): number {
  return BUCKETS.findLastIndex((b) => ms >= b.min);
}
export const levelOf = (ms: number): Level => BUCKETS[Math.max(0, bucketIndex(ms))].level;

/** One row of activeSql(). `trace` is "" on an idle instance's marker record. */
export type ActiveRow = {
  service: string; instance: string; at: number; nowMs: number; total: number;
  name: string; endpoint: string; trace: string; span: string; elapsed: number; thread: string; state: string; stack: string;
};

/**
 * The latest snapshot of every instance (within ACTIVE_LOOKBACK_SEC): each instance's longest-running row first
 * (so no instance drops out under the shared LIMIT), then the rest longest-running first.
 * `scopeSql` is scopeWhere()'s trusted fragment. Params: lookback, body, limit, plus the scope params.
 * `endpoint` is the endpoint id (ENDPOINT_ID_SQL over the server span's name).
 */
export function activeSql(scopeSql: string): string {
  const where = `Timestamp >= now() - INTERVAL {lookback:UInt32} SECOND AND Body = {body:String}${scopeSql}`;
  return `SELECT ServiceName AS service, ${INSTANCE_COL} AS instance, toUnixTimestamp64Milli(Timestamp) AS at,
      toUnixTimestamp64Milli(now64(3)) AS nowMs, toUInt32OrZero(LogAttributes['total']) AS total,
      LogAttributes['span_name'] AS name, if(name = '', '', ${ENDPOINT_ID_SQL.replace("SpanName", "name")}) AS endpoint,
      LogAttributes['trace_id'] AS trace, LogAttributes['span_id'] AS span, toUInt64OrZero(LogAttributes['elapsed_ms']) AS elapsed,
      LogAttributes['thread_name'] AS thread, LogAttributes['thread_state'] AS state, LogAttributes['stack'] AS stack,
      row_number() OVER (PARTITION BY service, instance ORDER BY elapsed DESC) AS nth
    FROM otel_logs
    WHERE ${where}
      AND (ServiceName, ${INSTANCE_COL}, Timestamp) IN (
        SELECT ServiceName, ${INSTANCE_COL}, max(Timestamp) FROM otel_logs WHERE ${where} GROUP BY ServiceName, ${INSTANCE_COL})
    ORDER BY nth = 1 DESC, elapsed DESC LIMIT {limit:UInt32}`;
}

export type InstanceSnapshot = {
  service: string; instance: string; ageSec: number;
  total: number; // all in flight, including any the extension left out (threshold, 200 cap)
  buckets: number[]; // reported requests per BUCKETS entry
};

/** Per-instance counts, ordered by service then instance. */
export function byInstance(rows: ActiveRow[]): InstanceSnapshot[] {
  const map = new Map<string, InstanceSnapshot>();
  for (const r of rows) {
    const key = `${r.service}\u0000${r.instance}`;
    let s = map.get(key);
    if (!s) map.set(key, (s = { service: r.service, instance: r.instance, ageSec: Math.max(0, (r.nowMs - r.at) / 1000), total: 0, buckets: BUCKETS.map(() => 0) }));
    s.total = Math.max(s.total, r.total);
    if (r.trace) s.buckets[bucketIndex(r.elapsed)]++;
  }
  return [...map.values()].sort((a, b) => a.service.localeCompare(b.service) || a.instance.localeCompare(b.instance));
}

/** Requests only (no idle markers), longest-running first (activeSql puts each instance's top row first). */
export const requests = (rows: ActiveRow[]) => rows.filter((r) => r.trace).sort((a, b) => b.elapsed - a.elapsed);
