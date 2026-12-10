// Trace search over entry spans (SpanKind = 'Server', one row per transaction): URL params and the bound WHERE.
// No next/* or "@/" imports so node:test can load it.
import { INSTANCE_COL, parseScope, scopeWhere, type Scope } from "./scope.ts";
import type { Param } from "./clickhouse.ts";
import { RAW_TTL_SECONDS } from "./rollups.ts";
import { parseWindow, setWindow, windowParams, windowWhere, type TimeWindow } from "./time-window.ts";

// Raw otel_traces only (72h TTL).
export const TRACE_RANGES = { "15m": 900, "1h": 3600, "6h": 21600, "24h": 86400, "72h": 259200 } as const;
export type TraceRange = keyof typeof TRACE_RANGES;
export const traceRanges = Object.keys(TRACE_RANGES) as TraceRange[];
export const STATUSES = ["all", "error", "ok"] as const;
export type TraceStatus = (typeof STATUSES)[number];
export const TRACE_SORTS = ["newest", "slowest"] as const;
export type TraceSort = (typeof TRACE_SORTS)[number];
/** Rows per page. */
export const TRACE_PAGE = 100;

export type TraceParams = Scope & {
  range: TraceRange;
  endpoint?: string; // exact SpanName
  min?: number; // ms
  max?: number; // ms
  status: TraceStatus;
  http?: string; // "2xx".."5xx" or an exact 3-digit code
  attr?: string; // attribute key; with val, matches SpanAttributes or ResourceAttributes
  val?: string;
  sort: TraceSort;
  before?: string; // newest-sort cursor "<ns>-<spanId>": rows strictly older than that span
  w: TimeWindow;
};
/** Raw spans only: windows inside raw retention. */
export const TRACE_LIMITS = { max: TRACE_RANGES["72h"], oldest: RAW_TTL_SECONDS };

type Source = Record<string, string | string[] | undefined>;
const one = (sp: Source, k: string) => {
  const v = sp[k];
  return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
};
const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);
const msOf = (s?: string) => {
  const n = Number(s);
  return s && Number.isFinite(n) && n >= 0 && n < 1e9 ? Math.round(n * 1000) / 1000 : undefined;
};

/** A trace id typed into the search box (32 hex), lowercased; undefined otherwise. */
export const traceIdOf = (s?: string | string[]) => {
  const v = (Array.isArray(s) ? s[0] : s)?.trim() ?? "";
  return /^[0-9a-f]{32}$/i.test(v) ? v.toLowerCase() : undefined;
};

/** `now`: unix s (validates ?from=&to=). */
export function parseTraceParams(sp: Source, now: number): TraceParams {
  const { service, instances } = parseScope(sp);
  let min = msOf(one(sp, "min"));
  let max = msOf(one(sp, "max"));
  if (min !== undefined && max !== undefined && min > max) [min, max] = [max, min];
  const http = one(sp, "http")?.toLowerCase();
  const attr = one(sp, "attr")?.slice(0, 100);
  const val = one(sp, "val")?.slice(0, 200);
  const sort = pick(one(sp, "sort"), TRACE_SORTS, "newest");
  const before = one(sp, "before");
  const range = pick(one(sp, "range"), traceRanges, "1h");
  return {
    service,
    instances: service ? instances : [],
    range,
    endpoint: one(sp, "endpoint")?.slice(0, 300),
    min,
    max,
    status: pick(one(sp, "status"), STATUSES, "all"),
    http: http && /^([1-5]xx|[1-5]\d\d)$/.test(http) ? http : undefined,
    // A key without a value (or the reverse) is not a filter.
    ...(attr && val && { attr, val }),
    sort,
    before: sort === "newest" && before && /^\d{1,19}-[0-9a-f]{16}$/.test(before) ? before : undefined,
    w: parseWindow(one(sp, "from"), one(sp, "to"), TRACE_RANGES[range], TRACE_LIMITS, now),
  };
}

/** Query string for links that keep the current view; defaults are left out. `over` replaces fields (undefined drops one). */
export function traceSearch(p: TraceParams, over: Partial<TraceParams> = {}): string {
  const v = { ...p, ...over };
  const q = new URLSearchParams();
  if (v.service) q.set("service", v.service);
  for (const i of v.service ? v.instances : []) q.append("instance", i);
  if (v.range !== "1h") q.set("range", v.range);
  if (v.endpoint) q.set("endpoint", v.endpoint);
  if (v.min !== undefined) q.set("min", String(v.min));
  if (v.max !== undefined) q.set("max", String(v.max));
  if (v.status !== "all") q.set("status", v.status);
  if (v.http) q.set("http", v.http);
  if (v.attr && v.val) {
    q.set("attr", v.attr);
    q.set("val", v.val);
  }
  if (v.sort !== "newest") q.set("sort", v.sort);
  if (v.before) q.set("before", v.before);
  setWindow(q, v.w);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** HTTP status code of a span (new semconv name first), 0 when absent. */
const HTTP_CODE_SQL =
  "toUInt16OrZero(coalesce(nullIf(SpanAttributes['http.response.status_code'], ''), SpanAttributes['http.status_code']))";
const HTTP_METHOD_SQL =
  "coalesce(nullIf(SpanAttributes['http.request.method'], ''), SpanAttributes['http.method'])";

/**
 * WHERE body over otel_traces for the matched set (no paging cursor) + bound params. Values are never interpolated.
 * The scope's service filter comes first so the (ServiceName, SpanName, time) sort key prunes.
 */
export function traceWhere(p: TraceParams): { sql: string; params: Record<string, Param> } {
  const scope = scopeWhere(p);
  let sql = `${windowWhere(p.w, "Timestamp")} AND SpanKind = 'Server'${scope.sql}`;
  const params: Record<string, Param> = { ...windowParams(p.w), ...scope.params };
  if (p.endpoint) {
    sql += " AND SpanName = {endpoint:String}";
    params.endpoint = p.endpoint;
  }
  if (p.min !== undefined) {
    sql += " AND Duration >= {minNs:UInt64}";
    params.minNs = Math.round(p.min * 1e6);
  }
  if (p.max !== undefined) {
    sql += " AND Duration <= {maxNs:UInt64}";
    params.maxNs = Math.round(p.max * 1e6);
  }
  if (p.status === "error") sql += " AND StatusCode = 'Error'";
  if (p.status === "ok") sql += " AND StatusCode != 'Error'";
  if (p.http) {
    const cls = p.http.endsWith("xx");
    const lo = Number(cls ? `${p.http[0]}00` : p.http);
    sql += ` AND ${HTTP_CODE_SQL} BETWEEN {httpLo:UInt16} AND {httpHi:UInt16}`;
    Object.assign(params, { httpLo: lo, httpHi: cls ? lo + 99 : lo });
  }
  if (p.attr && p.val) {
    sql += " AND (SpanAttributes[{attr:String}] = {val:String} OR ResourceAttributes[{attr:String}] = {val:String})";
    Object.assign(params, { attr: p.attr, val: p.val });
  }
  return { sql, params };
}

/** One page of results: newest pages by a (Timestamp, SpanId) keyset cursor; slowest is a plain top-N. */
export function traceListSql(p: TraceParams): { sql: string; params: Record<string, Param> } {
  const { sql, params } = traceWhere(p);
  let where = sql;
  if (p.sort === "newest" && p.before) {
    const [ns, span] = p.before.split("-");
    where += " AND (Timestamp, SpanId) < (fromUnixTimestamp64Nano({beforeNs:UInt64}), {beforeSpan:String})";
    Object.assign(params, { beforeNs: ns, beforeSpan: span });
  }
  const order = p.sort === "slowest" ? "Duration DESC" : "Timestamp DESC, SpanId DESC";
  return {
    sql: `SELECT toString(toUnixTimestamp64Nano(Timestamp)) AS ns, TraceId AS traceId, SpanId AS spanId,
        ServiceName AS service, ${INSTANCE_COL} AS instance, SpanName AS endpoint,
        ${HTTP_METHOD_SQL} AS method, ${HTTP_CODE_SQL} AS code, Duration / 1e6 AS ms, StatusCode = 'Error' AS err
      FROM otel_traces WHERE ${where}
      ORDER BY ${order} LIMIT {limit:UInt32}`,
    params: { ...params, limit: TRACE_PAGE + 1 },
  };
}

/** Cursor for the page after `last` (newest sort). */
export const cursorOf = (last: { ns: string; spanId: string }) => `${last.ns}-${last.spanId}`;
