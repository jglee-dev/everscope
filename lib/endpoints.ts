// Endpoint (service + Server SpanName) list and detail: URL params, the id rule and the SQL.
// No next/* or "@/" imports so node:test can load it.
import { INSTANCE_COL, parseScope, scopeWhere, type Scope } from "./scope.ts";
import { RAW_TTL_SECONDS, SERVICE_RANGES, type ServiceRange, type SpanSource } from "./rollups.ts";
import { callSpans, groupSql, type CallKind, type CallRange } from "./calls.ts";
import type { TraceRange } from "./traces.ts";

// Same ranges as the service page; > 1h reads the rollup (serviceSource), so 7d works.
export const ENDPOINT_RANGES = SERVICE_RANGES;
export type EndpointRange = ServiceRange;
export const ENDPOINT_SORTS = ["total", "calls", "p95", "errors"] as const;
export type EndpointSort = (typeof ENDPOINT_SORTS)[number];

export type EndpointParams = Scope & { range: EndpointRange; sort: EndpointSort; q: string };

type Source = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);

export function parseEndpointParams(sp: Source): EndpointParams {
  const { service, instances } = parseScope(sp);
  return {
    service,
    instances: service ? instances : [],
    range: pick(one(sp.range), Object.keys(ENDPOINT_RANGES) as EndpointRange[], "1h"),
    sort: pick(one(sp.sort), ENDPOINT_SORTS, "total"),
    q: (one(sp.q) ?? "").trim().slice(0, 200),
  };
}

/** Query string for an endpoints URL; defaults are left out. `id` is not part of it. */
export function endpointSearch(p: EndpointParams, over: Partial<EndpointParams> = {}): string {
  const v = { ...p, ...over };
  const q = new URLSearchParams();
  if (v.range !== "1h") q.set("range", v.range);
  if (v.sort !== "total") q.set("sort", v.sort);
  if (v.q) q.set("q", v.q);
  if (v.service) q.set("service", v.service);
  for (const i of v.service ? v.instances : []) q.append("instance", i);
  const s = q.toString();
  return s ? `?${s}` : "";
}

/** Closest range on raw-only pages (trace search keeps 72h, calls 24h). */
export const traceRange = (r: EndpointRange): TraceRange => (r === "7d" ? "72h" : r);
export const callRange = (r: EndpointRange): CallRange => (r === "7d" ? "24h" : r);

/** Endpoint id: hash of (service, SpanName), the same on otel_traces and the rollup (as calls ids are). */
export const ENDPOINT_ID_SQL = "lower(hex(cityHash64(ServiceName, SpanName)))";

/** ORDER BY column for each sort (whitelisted: the key is user input). */
const SORT_COLUMN: Record<EndpointSort, string> = { total: "total", calls: "n", p95: "p95", errors: "errors" };

/** Per-endpoint stats over a span source; `where` is a trusted fragment starting with " AND". Params: seconds + its own. */
const statsSql = (src: SpanSource, where: string) => `SELECT ServiceName AS service, SpanName AS name, ${ENDPOINT_ID_SQL} AS id,
      ${src.calls} AS n, ${src.errors} AS errors, ${src.avgMs} AS avg, ${src.p95Ms} AS p95, ${src.maxMs} AS max, avg * n AS total
    FROM ${src.table}
    WHERE ${src.ts} >= now() - {seconds:UInt32} AND ${src.where}${where}
    GROUP BY ServiceName, SpanName`;

/**
 * The list: top 100 by `sort`, each row carrying the scope-wide totals (before the ?q filter) for the share bar.
 * Params: seconds, q, scopeWhere(p, src.instance)'s.
 */
export function listSql(src: SpanSource, p: EndpointParams) {
  const scope = scopeWhere(p, src.instance);
  return {
    sql: `SELECT * FROM (
        SELECT *, sum(total) OVER () AS allTotal, sum(n) OVER () AS allN, sum(errors) OVER () AS allErrors
        FROM (${statsSql(src, scope.sql)}))
      WHERE {q:String} = '' OR positionCaseInsensitive(name, {q:String}) > 0
      ORDER BY ${SORT_COLUMN[p.sort]} DESC, total DESC LIMIT 100`,
    params: { seconds: ENDPOINT_RANGES[p.range].seconds, q: p.q, ...scope.params },
  };
}

/** Header: the endpoint's service, name and range KPIs. Params: listSql()'s (without q) plus id. */
export function headSql(src: SpanSource, p: EndpointParams, id: string) {
  const scope = scopeWhere(p, src.instance);
  return {
    sql: `${statsSql(src, `${scope.sql} AND ${ENDPOINT_ID_SQL} = {id:String}`)} LIMIT 1`,
    params: { seconds: ENDPOINT_RANGES[p.range].seconds, id, ...scope.params },
  };
}

/** Rows of transactions the downstream table reads (the latest N server spans of the endpoint in raw range). */
export const TXN_LIMIT = 5000;

/**
 * Detail queries once the header resolved the id to (service, name). Every query filters ServiceName + SpanName
 * (sort key). Raw-only parts (downstream, slowest) clip the range to raw retention, as versions.tsx does.
 */
export function detailSql(src: SpanSource, p: EndpointParams, service: string, name: string) {
  const { seconds, step } = ENDPOINT_RANGES[p.range];
  const scope = scopeWhere({ instances: p.instances }, src.instance);
  const raw = scopeWhere({ instances: p.instances });
  const key = "ServiceName = {service:String} AND SpanName = {name:String}";
  const bucketed = { service, name, seconds, step, ...scope.params };
  const rawParams = { service, name, seconds: Math.min(seconds, RAW_TTL_SECONDS), ...raw.params };
  // A CTE, not repeated inline subqueries: ClickHouse 26.3 rejects ORDER BY ... LIMIT subqueries nested in scalar/IN
  // expressions ("Cannot check Sorting plan step for correlated expressions").
  const txn = `WITH txn AS (SELECT TraceId, Timestamp AS t FROM otel_traces
      WHERE Timestamp >= now() - {seconds:UInt32} AND SpanKind = 'Server' AND ${key}${raw.sql}
      ORDER BY Timestamp DESC LIMIT ${TXN_LIMIT})`;
  // Client spans of the endpoint's own service inside those traces (calls it makes; other services' calls are on their pages),
  // bounded by the oldest selected transaction: children start after their server span.
  const downstream = (kind: CallKind) => ({
    sql: `${txn} SELECT id, label, method, host, path, n, total, avg, p95, errors,
        (SELECT count() FROM txn) AS txns, n / txns AS perTxn
      FROM (${groupSql(callSpans(kind, ` AND ServiceName = {service:String} AND TraceId IN (SELECT TraceId FROM txn)`, `(SELECT min(t) FROM txn)`))})
      ORDER BY total DESC LIMIT 30`,
    params: rawParams,
  });
  return {
    chart: {
      sql: `SELECT intDiv(toUnixTimestamp(${src.ts}), {step:UInt32}) * {step:UInt32} AS t,
          ${src.calls} AS n, ${src.errors} AS errors, ${src.p95Ms} AS p95
        FROM ${src.table}
        WHERE ${key} AND ${src.where}${scope.sql}
          AND ${src.ts} >= toDateTime(intDiv(toUnixTimestamp(now()) - {seconds:UInt32}, {step:UInt32}) * {step:UInt32})
        GROUP BY t
        ORDER BY t WITH FILL
          FROM intDiv(toUnixTimestamp(now()) - {seconds:UInt32}, {step:UInt32}) * {step:UInt32}
          TO toUnixTimestamp(now()) STEP {step:UInt32}`,
      params: bucketed,
    },
    instances: {
      sql: `SELECT ${src.instance} AS instance, ${src.calls} AS n, ${src.errors} AS errors, ${src.avgMs} AS avg,
          ${src.p95Ms} AS p95, ${src.maxMs} AS max, avg * n AS total
        FROM ${src.table}
        WHERE ${key} AND ${src.where} AND ${src.ts} >= now() - {seconds:UInt32}${scope.sql}
        GROUP BY instance ORDER BY total DESC LIMIT 50`,
      params: bucketed,
    },
    sql: downstream("sql"),
    http: downstream("http"),
    slowest: {
      sql: `SELECT toUnixTimestamp64Milli(Timestamp) AS time, Duration / 1e6 AS ms, ${INSTANCE_COL} AS instance,
          StatusCode AS status,
          toUInt16OrZero(coalesce(nullIf(SpanAttributes['http.response.status_code'], ''), SpanAttributes['http.status_code'])) AS code,
          TraceId AS traceId
        FROM otel_traces
        WHERE Timestamp >= now() - {seconds:UInt32} AND SpanKind = 'Server' AND ${key}${raw.sql}
        ORDER BY Duration DESC LIMIT 20`,
      params: rawParams,
    },
  };
}
