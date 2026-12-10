// Log explorer filters: parsed from the URL, turned into a bound-parameter WHERE clause over otel_logs.
import { isLevel, minSeverity, type Level } from "./severity.ts";
import { INSTANCE_COL, parseScope } from "./scope.ts";
import type { Param } from "./clickhouse.ts";
import { RAW_TTL_SECONDS } from "./rollups.ts";
import { ACTIVE_BODY } from "./active.ts";
import { parseWindow, setWindow, windowParams, windowWhere, type TimeWindow } from "./time-window.ts";

// Histogram bucket size scales with the range (~60-72 bars).
export const RANGES = {
  "15m": { seconds: 900, step: 15 },
  "1h": { seconds: 3600, step: 60 },
  "6h": { seconds: 21600, step: 300 },
  "24h": { seconds: 86400, step: 1200 },
} as const;
export type Range = keyof typeof RANGES;
export const ranges = Object.keys(RANGES) as Range[];

export type LogFilters = {
  service?: string;
  instances: string[]; // service.instance.id group (repeated ?instance=); only meaningful with a service
  level?: Level; // minimum level
  q?: string;
  traceId?: string;
  range: Range;
  before?: number; // exclusive upper bound, epoch ms
  w: TimeWindow;
};
/** Logs keep 72h (collector TTL); windows up to the longest range. */
export const LOG_LIMITS = { max: RANGES["24h"].seconds, oldest: RAW_TTL_SECONDS };

type SearchParamsLike = URLSearchParams | Record<string, string | string[] | undefined>;

function get(sp: SearchParamsLike, key: string): string | undefined {
  const v = sp instanceof URLSearchParams ? sp.get(key) : sp[key];
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s : undefined;
}

/** `now`: unix s (validates ?from=&to=). */
export function parseFilters(sp: SearchParamsLike, now: number): LogFilters {
  const service = get(sp, "service");
  const level = get(sp, "level");
  const q = get(sp, "q");
  const traceId = get(sp, "traceId");
  const range = get(sp, "range");
  const before = get(sp, "before");
  const svc = service && service.length <= 256 ? service : undefined;
  const r = range && range in RANGES ? (range as Range) : "1h";
  return {
    service: svc,
    instances: svc ? parseScope(sp).instances : [],
    level: level && isLevel(level) ? level : undefined,
    q: q?.slice(0, 256),
    traceId: traceId && /^[0-9a-f]{32}$/i.test(traceId) ? traceId.toLowerCase() : undefined,
    range: r,
    before: before && /^\d{1,15}$/.test(before) ? Number(before) : undefined,
    w: parseWindow(get(sp, "from"), get(sp, "to"), RANGES[r].seconds, LOG_LIMITS, now),
  };
}

/** Back to a query string (drops empty values); `over` replaces fields, e.g. a new cursor. */
export function toSearch(f: LogFilters, over: Partial<LogFilters> = {}): string {
  const qs = new URLSearchParams();
  for (const [k, v] of Object.entries({ ...f, ...over })) {
    if (k === "instances") for (const i of (v as string[] | undefined) ?? []) qs.append("instance", i);
    else if (k === "w") setWindow(qs, v as TimeWindow | undefined);
    else if (v !== undefined && v !== "") qs.set(k, String(v));
  }
  return qs.toString();
}

/**
 * WHERE fragment + params for otel_logs. User input only ever travels in params.
 * `paging: false` drops the `before` cursor (the histogram shows the whole range).
 */
export function buildWhere(f: LogFilters, { paging = true } = {}) {
  const where = [windowWhere(f.w, "Timestamp")];
  const params: Record<string, Param> = { ...windowParams(f.w) };
  // The active-service extension's snapshots are data for /active, not application logs.
  where.push("Body != {activeBody:String}");
  params.activeBody = ACTIVE_BODY;
  if (f.service) {
    where.push("ServiceName = {service:String}");
    params.service = f.service;
  }
  if (f.service && f.instances.length) {
    where.push(`${INSTANCE_COL} IN {instances:Array(String)}`);
    params.instances = f.instances;
  }
  if (f.level) {
    where.push("SeverityNumber >= {minSeverity:UInt8}");
    params.minSeverity = minSeverity[f.level];
  }
  if (f.traceId) {
    where.push("TraceId = {traceId:String}");
    params.traceId = f.traceId;
  }
  if (f.q) {
    const tokens = /^[\x00-\x7f]*$/.test(f.q) ? f.q.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean) : [];
    // Whole-word match on the lower(Body) text index; ClickHouse's lower() is ASCII-only, so non-ASCII falls back to a substring scan.
    if (tokens.length) {
      where.push("hasAllTokens(lower(Body), {tokens:Array(String)})");
      params.tokens = tokens;
    }
    // Several words or punctuation: the exact phrase must also appear.
    if (tokens.length !== 1 || tokens[0] !== f.q.toLowerCase()) {
      where.push("positionCaseInsensitiveUTF8(Body, {q:String}) > 0");
      params.q = f.q;
    }
  }
  if (paging && f.before !== undefined) {
    where.push("Timestamp < fromUnixTimestamp64Milli({before:Int64})");
    params.before = f.before;
  }
  return { where: where.join(" AND "), params };
}

/**
 * Cut `limit + 1` newest-first rows into a page and the next `before` cursor.
 * Rows sharing the last row's millisecond move to the next page, so equal timestamps are never split.
 */
export function paginate<T extends { ms: number }>(rows: T[], limit: number): { rows: T[]; next?: number } {
  if (rows.length <= limit) return { rows };
  const page = rows.slice(0, limit);
  const lastMs = page[limit - 1].ms;
  if (rows[limit].ms !== lastMs) return { rows: page, next: lastMs };
  const kept = page.filter((r) => r.ms !== lastMs);
  // shortcut: a whole page within one millisecond skips that ms's overflow; use an ns cursor if that ever happens.
  if (kept.length === 0) return { rows: page, next: lastMs };
  return { rows: kept, next: lastMs + 1 };
}
