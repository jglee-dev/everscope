// SQL and outbound HTTP call analysis: URL params, the span -> call-group SQL, and the path template rule.
// No next/* or "@/" imports so node:test can load it.
import { INSTANCE_COL, parseScope, scopeWhere, type Scope } from "./scope.ts";
import { RAW_TTL_SECONDS } from "./rollups.ts";
import { fillSql, parseWindow, setWindow, startSql, windowParams, windowStep, windowWhere, type TimeWindow } from "./time-window.ts";

// Raw spans only (72h TTL); buckets give each chart ~30-72 points.
export const CALL_RANGES = {
  "15m": { seconds: 900, step: 30 },
  "1h": { seconds: 3600, step: 60 },
  "6h": { seconds: 21600, step: 300 },
  "24h": { seconds: 86400, step: 1200 },
} as const;
export type CallRange = keyof typeof CALL_RANGES;
export const KINDS = ["sql", "http"] as const;
export type CallKind = (typeof KINDS)[number];
export const SORTS = ["total", "calls", "avg", "p95", "errors"] as const;
export type CallSort = (typeof SORTS)[number];

export type CallParams = Scope & { kind: CallKind; range: CallRange; sort: CallSort; q: string; w: TimeWindow };
/** Raw spans only: windows up to the longest range, inside raw retention. */
export const CALL_LIMITS = { max: CALL_RANGES["24h"].seconds, oldest: RAW_TTL_SECONDS };

type Source = Record<string, string | string[] | undefined>;
const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v);
const pick = <T extends string>(v: unknown, ok: readonly T[], d: T): T => (ok.includes(v as T) ? (v as T) : d);

/** `now`: unix s (validates ?from=&to=). */
export function parseCallParams(sp: Source, now: number): CallParams {
  const range = pick(one(sp.range), Object.keys(CALL_RANGES) as CallRange[], "1h");
  return {
    ...parseScope(sp),
    kind: pick(one(sp.kind), KINDS, "sql"),
    range,
    sort: pick(one(sp.sort), SORTS, "total"),
    q: (one(sp.q) ?? "").trim().slice(0, 200),
    w: parseWindow(one(sp.from), one(sp.to), CALL_RANGES[range].seconds, CALL_LIMITS, now),
  };
}

/** Query string for a calls URL; defaults are left out so links stay short. `id` is not part of it. */
export function callSearch(p: CallParams, over: Partial<CallParams> = {}): string {
  const v = { ...p, ...over };
  const q = new URLSearchParams();
  if (v.kind !== "sql") q.set("kind", v.kind);
  if (v.range !== "1h") q.set("range", v.range);
  if (v.sort !== "total") q.set("sort", v.sort);
  if (v.q) q.set("q", v.q);
  if (v.service) q.set("service", v.service);
  for (const i of v.service ? v.instances : []) q.append("instance", i);
  setWindow(q, v.w);
  const s = q.toString();
  return s ? `?${s}` : "";
}

// A path segment that is an id: all digits, a UUID, or 16+ hex chars. RE2 (ClickHouse) and JS read it the same way.
export const ID_SEGMENT = "^([0-9]+|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{16,})$";
const idSegment = new RegExp(ID_SEGMENT);

/** /orders/18/items/<uuid> -> /orders/{id}/items/{id}. Mirrors PATH_TEMPLATE_SQL. */
export function pathTemplate(path: string): string {
  return path
    .split("/")
    .map((s) => (idSegment.test(s) ? "{id}" : s))
    .join("/");
}

// scheme://[userinfo@]host[:port] -> host[:port]. Mirrors the SQL fallback (ClickHouse domain() drops dot-less hosts).
const AUTHORITY = "^[^:/?#]+://(?:[^@/?#]*@)?([^/?#]*)";
export const authority = (url: string) => new RegExp(AUTHORITY).exec(url)?.[1] ?? "";

const attr = (k: string) => `SpanAttributes['${k}']`;
/** First non-empty of the given span attributes (new semconv name first). */
const either = (...keys: string[]) => `coalesce(${keys.map((k) => `nullIf(${attr(k)}, '')`).join(", ")}, '')`;
const PATH_TEMPLATE_SQL = (p: string) =>
  `arrayStringConcat(arrayMap(s -> if(match(s, '${ID_SEGMENT}'), '{id}', s), splitByChar('/', ${p})), '/')`;

/**
 * One row per matching Client span with the columns every calls query reads. `scopeSql` is scopeWhere()'s
 * trusted fragment, `time` a trusted condition on Timestamp. Params: the time condition's plus the scope params.
 * Groups: SQL by (service, db system, normalizeQuery(statement)), never db.name/SpanName (random per in-memory DB);
 * HTTP by (service, method, host, path template). `id` is that key's hash, stable across requests.
 */
export function callSpans(kind: CallKind, scopeSql: string, time: string): string {
  const common = `Timestamp AS ts, ServiceName AS service, ${INSTANCE_COL} AS instance, Duration / 1e6 AS ms,
      TraceId, SpanId, ParentSpanId`;
  const where = `WHERE ${time} AND SpanKind = 'Client'${scopeSql}`;
  if (kind === "sql")
    return `SELECT ${common}, StatusCode = 'Error' AS err, StatusCode AS status, 0 AS code,
      ${either("db.query.text", "db.statement")} AS stmt, ${either("db.namespace", "db.name")} AS ns,
      -- SpanName fallback ("SELECT <db>.<table>") drops the db name: in-memory DB names are random per process.
      if(stmt != '', stmt, if(ns != '', replaceOne(SpanName, concat(ns, '.'), ''), SpanName)) AS raw,
      normalizeQuery(raw) AS label, ${either("db.system.name", "db.system")} AS sys,
      ${either("db.operation.name", "db.operation")} AS op, ${either("db.collection.name", "db.sql.table")} AS tbl,
      '' AS method, '' AS host, '' AS path, lower(hex(cityHash64(service, sys, label))) AS id
    FROM otel_traces ${where} AND sys != ''`;
  const url = either("url.full", "http.url");
  return `SELECT ${common}, ${url} AS raw, ${either("http.request.method", "http.method")} AS method,
      toUInt16OrZero(${either("http.response.status_code", "http.status_code")}) AS code,
      StatusCode = 'Error' OR code >= 500 AS err, StatusCode AS status,
      ${either("server.address", "net.peer.name")} AS peer_host, ${either("server.port", "net.peer.port")} AS peer_port,
      if(peer_host != '', concat(peer_host, if(peer_port != '', concat(':', peer_port), '')), extract(raw, '${AUTHORITY}')) AS host,
      ${PATH_TEMPLATE_SQL(`if(${attr("url.path")} != '', ${attr("url.path")}, path(raw))`)} AS path,
      concat(method, ' ', host, path) AS label, '' AS sys, '' AS op, '' AS tbl,
      lower(hex(cityHash64(service, method, host, path))) AS id
    FROM otel_traces ${where} AND method != ''
      AND ${either("db.system.name", "db.system")} = ''`; // HTTP-based DB clients (e.g. Elasticsearch) count as SQL tab only
}

/** callSpans() for a scope, with its bound params. */
export function callSource(p: Pick<CallParams, "kind" | "range" | "service" | "instances" | "w">, aligned = false) {
  const scope = scopeWhere(p);
  const step = windowStep(p.w, CALL_RANGES[p.range].step);
  // aligned: start on a chart bucket boundary (detail page) so the first bucket is complete, not a fake dip.
  return { sql: callSpans(p.kind, scope.sql, windowWhere(p.w, "Timestamp", aligned)), params: { ...windowParams(p.w), step, ...scope.params } };
}

/** ORDER BY column for each sort (whitelisted: the key is user input). */
export const SORT_COLUMN: Record<CallSort, string> = { total: "total", calls: "n", avg: "avg", p95: "p95", errors: "errors" };

/** The instrumented service an outbound host points at: host (port dropped) equal to an instance id or service name. */
export function hostService(host: string, known: { service: string; instance: string }[]): string | undefined {
  const h = host.replace(/:\d+$/, "").toLowerCase();
  if (!h) return undefined;
  return known.find((k) => k.instance.toLowerCase() === h || k.service.toLowerCase() === h)?.service;
}

/** Durations: ms below 1s, seconds above (1 decimal either way). */
export function formatMs(ms: number, locale: string): string {
  const n = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return ms >= 1000 ? `${n.format(ms / 1000)} s` : `${n.format(ms)} ms`;
}

/** Per-group totals over `src` (a callSpans() query). Status classes are 0 for SQL. */
export const groupSql = (src: string) => `SELECT id, any(service) AS service, any(label) AS label, any(sys) AS sys, any(op) AS op,
    any(tbl) AS tbl, any(method) AS method, any(host) AS host, any(path) AS path,
    count() AS n, sum(ms) AS total, avg(ms) AS avg, quantile(0.95)(ms) AS p95, max(ms) AS max, countIf(err) AS errors,
    countIf(intDiv(code, 100) = 2) AS c2, countIf(intDiv(code, 100) = 3) AS c3,
    countIf(intDiv(code, 100) = 4) AS c4, countIf(intDiv(code, 100) = 5) AS c5
  FROM (${src}) GROUP BY id`;

/**
 * The list: groups sorted by `sort`, top 100, each row carrying the scope-wide totals (all groups, before the
 * ?q filter) for the share bar and the summary line. Params: callSource()'s plus q (String).
 */
export const listSql = (src: string, sort: CallSort) => `SELECT * FROM (
    SELECT *, sum(total) OVER () AS allTotal, sum(n) OVER () AS allN, sum(errors) OVER () AS allErrors
    FROM (${groupSql(src)}))
  WHERE {q:String} = '' OR positionCaseInsensitive(label, {q:String}) > 0
  ORDER BY ${SORT_COLUMN[sort]} DESC, total DESC LIMIT 100`;

/** callSpans() narrowed to one group. Params: callSource()'s plus id (String). */
export const oneGroup = (src: string) => `SELECT * FROM (${src}) WHERE id = {id:String}`;

/**
 * Detail page queries over oneGroup() of an aligned callSource() (its params include step).
 * callers: the parent span of each call (same trace); the parent side gets 60s extra since a parent starts before
 * its child, and only parent ids this group references are read, so the join stays small (as on the topology page).
 * shortcut: parents that started >60s before the window are shown as "(no parent span)", widen the margin if long transactions matter.
 */
export const detailSql = (g: string, w: TimeWindow) => ({
  chart: `SELECT intDiv(toUnixTimestamp(ts), {step:UInt32}) * {step:UInt32} AS t, count() AS n, quantile(0.95)(ms) AS p95
    FROM (${g}) GROUP BY t
    ORDER BY t ${fillSql(w)}`,
  instances: `SELECT instance, count() AS n, sum(ms) AS total, avg(ms) AS avg, quantile(0.95)(ms) AS p95, max(ms) AS max,
      countIf(err) AS errors
    FROM (${g}) GROUP BY instance ORDER BY total DESC LIMIT 50`,
  callers: `WITH calls AS (SELECT TraceId, ParentSpanId, ms, err FROM (${g}))
    SELECT p.ServiceName AS service, p.SpanName AS name, count() AS n, sum(c.ms) AS total, avg(c.ms) AS avg,
      countIf(c.err) AS errors
    FROM calls AS c LEFT JOIN (
      SELECT TraceId, SpanId, ServiceName, SpanName FROM otel_traces
      WHERE Timestamp >= toDateTime(${startSql(w)} - {step:UInt32} - 60)${w.absolute ? " AND Timestamp < toDateTime({to:UInt32})" : ""} AND SpanId IN (SELECT ParentSpanId FROM calls)) AS p
    ON c.TraceId = p.TraceId AND c.ParentSpanId = p.SpanId
    GROUP BY service, name ORDER BY total DESC LIMIT 20`,
  samples: `SELECT toUnixTimestamp64Milli(ts) AS time, ms, instance, raw, status, code, TraceId AS traceId
    FROM (${g}) ORDER BY ms DESC LIMIT 20`,
});
