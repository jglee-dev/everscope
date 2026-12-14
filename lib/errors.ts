// Error groups (Sentry-style issues) over raw spans: URL params, message normalization and the occurrence SQL.
// No next/* or "@/" imports so node:test can load it.
import { parseScope, type Scope } from "./scope.ts";
import { RAW_TTL_SECONDS } from "./rollups.ts";
import { parseWindow, setWindow, startSql, type TimeWindow } from "./time-window.ts";

// Raw otel_traces only (72h TTL). step = range / 30 buckets (sparklines and the detail chart).
export const RANGES = {
  "15m": { seconds: 900, step: 30 },
  "1h": { seconds: 3600, step: 120 },
  "6h": { seconds: 21600, step: 720 },
  "24h": { seconds: 86400, step: 2880 },
} as const;
export type Range = keyof typeof RANGES;
export const ranges = Object.keys(RANGES) as Range[];
export const BUCKETS = 30;
/** Groups shown on the list page. */
export const GROUP_LIMIT = 100;

export type Sort = "count" | "recent";
/** ?status= on the list: active (default) = open + regressed. */
export const STATUS_FILTERS = ["active", "resolved", "ignored", "all"] as const;
export type StatusFilter = (typeof STATUS_FILTERS)[number];
export type ErrorParams = Scope & { range: Range; q?: string; sort: Sort; status: StatusFilter; w: TimeWindow };
/** Raw spans only: windows up to the longest range, inside raw retention. */
export const ERROR_LIMITS = { max: RANGES["24h"].seconds, oldest: RAW_TTL_SECONDS };

type SP = URLSearchParams | Record<string, string | string[] | undefined>;
const first = (sp: SP, k: string) => {
  const v = sp instanceof URLSearchParams ? sp.get(k) : sp[k];
  return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
};

/** `now`: unix s (validates ?from=&to=). */
export function parseErrorParams(sp: SP, now: number): ErrorParams {
  const r = first(sp, "range");
  const { service, instances } = parseScope(sp);
  const range = r && r in RANGES ? (r as Range) : "1h";
  return {
    service,
    instances: service ? instances : [],
    range,
    q: first(sp, "q")?.slice(0, 200),
    sort: first(sp, "sort") === "recent" ? "recent" : "count",
    status: STATUS_FILTERS.find((f) => f === first(sp, "status")) ?? "active",
    w: parseWindow(first(sp, "from"), first(sp, "to"), RANGES[range].seconds, ERROR_LIMITS, now),
  };
}

/** Sparkline / chart bucket: the range's own, or the absolute window split into BUCKETS. */
export const errorStep = (p: ErrorParams) => (p.w.absolute ? Math.ceil(p.w.seconds / BUCKETS) : RANGES[p.range].step);

/** Query string for links that keep the current view; `over` replaces fields (undefined drops one). */
export function errorSearch(p: Partial<ErrorParams>, over: Partial<ErrorParams> = {}): string {
  const m = { ...p, ...over };
  const qs = new URLSearchParams();
  if (m.range && m.range !== "1h") qs.set("range", m.range);
  if (m.service) qs.set("service", m.service);
  for (const i of m.service ? (m.instances ?? []) : []) qs.append("instance", i);
  if (m.q) qs.set("q", m.q);
  if (m.sort === "recent") qs.set("sort", "recent");
  if (m.status && m.status !== "active") qs.set("status", m.status);
  setWindow(qs, m.w);
  const s = qs.toString();
  return s ? `?${s}` : "";
}

/**
 * Message normalization for grouping errors without a stack trace: variable parts become placeholders,
 * applied in this order. The same RE2-compatible patterns run in ClickHouse via normalizeSql().
 *   'order 42 not found' -> 'order <n> not found'
 */
export const NORMALIZE: [RegExp, string][] = [
  [/"[^"]*"|'[^']*'/g, "<str>"],
  [/[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}/g, "<uuid>"],
  [/\b0x[0-9a-fA-F]+\b|\b[0-9a-fA-F]{16,}\b/g, "<hex>"],
  [/\d+/g, "<n>"],
];

export function normalizeMessage(s: string): string {
  return NORMALIZE.reduce((acc, [re, to]) => acc.replace(re, to), s);
}

/** A ClickHouse string literal for a constant (never for user input: that goes in bound params). */
export function sqlString(s: string): string {
  return `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
}

/** normalizeMessage() as a ClickHouse expression over `expr`. */
export function normalizeSql(expr: string): string {
  return NORMALIZE.reduce((acc, [re, to]) => `replaceRegexpAll(${acc}, ${sqlString(re.source)}, ${sqlString(to)})`, expr);
}

const INSTANCE = "ResourceAttributes['service.instance.id']";
const VERSION = "ResourceAttributes['service.version']";

/**
 * `occ` CTE: one row per error occurrence where `time` (a trusted condition on Timestamp; default [now - {since}, now)) holds, columns
 * ts, service, instance, version, TraceId, SpanId, SpanName, src ('exception' | 'status'), type, message, location, stack, code (HTTP status, (b) only),
 * status (StatusCode), attrs (SpanAttributes), fp. Unselected columns are pruned, so attrs costs nothing in the list.
 * (a) every exception span event; (b) StatusCode = 'Error' spans that carry no exception event.
 * `where` is an extra " AND ..." fragment on otel_traces with bound params only (scopeWhere()).
 */
export function occurrencesSql(where: string, time = "Timestamp >= now() - {since:UInt32}"): string {
  const status = "coalesce(nullIf(SpanAttributes['http.response.status_code'], ''), SpanAttributes['http.status_code'])";
  return `occ AS (
    SELECT ts, service, instance, version, TraceId, SpanId, SpanName, src, type, message, location, stack, code, status, attrs,
      lower(hex(cityHash64(fpKey))) AS fp
    FROM (
      SELECT ev_ts AS ts, ServiceName AS service, ${INSTANCE} AS instance, ${VERSION} AS version, TraceId, SpanId, SpanName, StatusCode AS status, SpanAttributes AS attrs,
        'exception' AS src, ev_attrs['exception.stacktrace'] AS stack,
        coalesce(nullIf(ev_attrs['exception.type'], ''),
          nullIf(trimBoth(extract(splitByChar('\\n', stack)[1], '^([^:]+):')), ''), 'Exception') AS type,
        ev_attrs['exception.message'] AS message,
        -- Top frame: first line starting with "at " (Java "\\tat pkg.Class.m(File.kt:34)", Node "    at fn (file:1:2)").
        replaceRegexpAll(arrayFirst(l -> match(l, '^\\\\s*at '), splitByChar('\\n', stack)), '^\\\\s+|\\\\s+$', '') AS location,
        concat(service, '\\0', type, '\\0', if(location != '', location, ${normalizeSql("message")})) AS fpKey, '' AS code
      FROM otel_traces
      ARRAY JOIN Events.Timestamp AS ev_ts, Events.Name AS ev_name, Events.Attributes AS ev_attrs
      WHERE ${time} AND has(Events.Name, 'exception') AND ev_name = 'exception'${where}
      UNION ALL
      SELECT Timestamp AS ts, ServiceName AS service, ${INSTANCE} AS instance, ${VERSION} AS version, TraceId, SpanId, SpanName, StatusCode AS status, SpanAttributes AS attrs,
        'status' AS src, '' AS stack,
        multiIf(code != '', concat('HTTP ', code), StatusMessage != '', StatusMessage, 'Error') AS type,
        StatusMessage AS message, concat(SpanKind, ' ', SpanName) AS location,
        -- HTTP codes stay as is; a status message (e.g. 'connect ECONNREFUSED 10.0.0.5:8080') is normalized.
        concat(service, '\\0', SpanKind, '\\0', SpanName, '\\0', if(code != '', type, ${normalizeSql("type")})) AS fpKey,
        ${status} AS code
      FROM otel_traces
      WHERE ${time} AND StatusCode = 'Error' AND NOT has(Events.Name, 'exception')${where}
    )
  )`;
}

/** Bucket index (0..BUCKETS-1) of `ts` in the window; params: windowParams(w) and step. */
export const bucketSql = (w: TimeWindow) =>
  `least(intDiv(toUnixTimestamp(ts) - ${startSql(w)}, {step:UInt32}), ${BUCKETS - 1})`;

/** Dense per-bucket counts from sumMap's sparse ([bucket], [count]) result. */
export function denseBuckets(keys: number[], values: number[]): number[] {
  const out = new Array<number>(BUCKETS).fill(0);
  keys.forEach((k, i) => {
    if (k >= 0 && k < BUCKETS) out[k] += values[i];
  });
  return out;
}

/** SVG polyline points for a sparkline in a w x h box (zero baseline at the bottom). */
export function sparkPoints(counts: number[], w: number, h: number): string {
  const max = Math.max(1, ...counts);
  const dx = counts.length > 1 ? w / (counts.length - 1) : 0;
  return counts.map((c, i) => `${+(i * dx).toFixed(1)},${+(h - (c / max) * (h - 1) - 0.5).toFixed(1)}`).join(" ");
}

/** "3 minutes ago" / "3분 전" for an age in seconds. */
export function relativeTime(secondsAgo: number, locale: string): string {
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  const s = Math.max(0, Math.round(secondsAgo));
  if (s < 60) return rtf.format(-s, "second");
  if (s < 3600) return rtf.format(-Math.floor(s / 60), "minute");
  if (s < 86400) return rtf.format(-Math.floor(s / 3600), "hour");
  return rtf.format(-Math.floor(s / 86400), "day");
}

/** A group's triage state: the stored status ('' = no row = open), with 'regressed' = resolved but seen again after resolvedAt. */
export type ErrorState = "open" | "resolved" | "regressed" | "ignored";

/** `resolvedAt` and `last` (latest occurrence) in the same unit; regressed counts as open everywhere. */
export function errorState(status: string, resolvedAt: number, last: number): ErrorState {
  if (status === "ignored") return "ignored";
  if (status === "resolved") return last > resolvedAt ? "regressed" : "resolved";
  return "open";
}

/** errorState() as a ClickHouse expression (trusted column expressions only). */
export const stateSql = (status: string, resolvedAt: string, last: string) =>
  `multiIf(${status} = 'ignored', 'ignored', ${status} = 'resolved', if(${last} > ${resolvedAt}, 'regressed', 'resolved'), 'open')`;

/** WHERE condition on a `state` column per list filter (constants: the filter is whitelisted by parseErrorParams). */
export const STATUS_FILTER_SQL: Record<StatusFilter, string> = {
  active: "state IN ('open', 'regressed')",
  resolved: "state = 'resolved'",
  ignored: "state = 'ignored'",
  all: "1",
};

/** Group ids are lower(hex(cityHash64(...))): up to 16 hex digits. */
export const isGroupId = (id: string) => /^[0-9a-f]{1,16}$/.test(id);
