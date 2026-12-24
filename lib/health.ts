// everscope's own health: is ClickHouse reachable, is telemetry arriving, is the disk filling up. Behind /api/health,
// the status page and the ingest_stopped / disk_low alerts. No next/* or "@/" imports so node:test can load it.
import { query } from "./clickhouse.ts";
import { RAW_TTL_SECONDS, ROLLUP_TABLE } from "./rollups.ts";

/** Nothing arriving for this long = ingest stopped. */
export const INGEST_STALE_SEC = 300;
const TIMEOUT = { timeoutMs: 3_000 };
const MAX_TIME = "SETTINGS max_execution_time = 3"; // the client timeout alone would leave the query running on the server

export type Signal = "traces" | "logs" | "metrics";
/** Per signal: seconds since its last arrival, rows received in the last 5 minutes and in how many different minutes. */
export type SignalRow = { signal: Signal; ago: number; rows5m: number; minutes: number };

// Arrival time comes from part metadata, not from the data: an insert writes a level-0 part stamped with ClickHouse's own
// clock, so sender clocks (ahead or behind) do not matter and no telemetry row is read. Merged-away parts stay listed
// for 8 minutes (old_parts_lifetime), so every insert of the last 5 minutes is seen. A merged part only says "5+ minutes ago".
// shortcut: relies on old_parts_lifetime staying above INGEST_STALE_SEC (default 480 s); revisit if merge_tree settings lower it.
const SIGNALS_SQL = `
WITH level = 0 AND modification_time > now() - ${INGEST_STALE_SEC} AS recent
SELECT multiIf(table = 'otel_traces', 'traces', table = 'otel_logs', 'logs', 'metrics') AS signal,
  greatest(0, dateDiff('second', max(if(level = 0, modification_time, least(max_time, modification_time, now() - ${INGEST_STALE_SEC}))), now())) AS ago,
  sumIf(rows, recent) AS rows5m, uniqExactIf(toStartOfMinute(modification_time), recent) AS minutes
FROM system.parts
WHERE database = currentDatabase() AND rows > 0 AND (table IN ('otel_traces', 'otel_logs') OR startsWith(table, 'otel_metrics_'))
GROUP BY signal
${MAX_TIME}`;

// Raw data expires after 72 h, the rollup after 90 days: rollup rows tell a long outage from a fresh install.
// shortcut: an install that sends only logs or metrics reads as "none" again once its raw data has expired.
const SERVER_SQL = `
SELECT uptime() AS uptime, count() AS rollups FROM system.parts
WHERE database = currentDatabase() AND table = '${ROLLUP_TABLE}' AND active AND rows > 0
${MAX_TIME}`;

/** All signals together. `ago` is undefined when no telemetry is stored; `uptime` = ClickHouse's, in seconds. */
export type Ingest = { ago?: number; minutes: number; uptime: number; ever: boolean; signals: SignalRow[] };

export function toIngest(signals: SignalRow[], server: { uptime: number; rollups: number }): Ingest {
  return {
    ago: signals.length ? Math.min(...signals.map((s) => s.ago)) : undefined,
    minutes: Math.max(0, ...signals.map((s) => s.minutes)),
    uptime: server.uptime,
    ever: signals.length > 0 || server.rollups > 0,
    signals,
  };
}

export async function loadIngest(): Promise<Ingest> {
  const [signals, [server]] = await Promise.all([
    query<SignalRow>(SIGNALS_SQL, {}, TIMEOUT),
    query<{ uptime: number; rollups: number }>(SERVER_SQL, {}, TIMEOUT),
  ]);
  return toIngest(signals, server);
}

/** "stale" only once ClickHouse itself has been up that long: nothing can arrive while it is off, and senders need time to reconnect. */
export const ingestState = (i: Ingest): "ok" | "stale" | "none" =>
  !i.ever ? "none" : (i.ago ?? Infinity) >= INGEST_STALE_SEC && i.uptime >= INGEST_STALE_SEC ? "stale" : "ok";

// --- /api/health ---

/** Public: enums only, nothing about versions, hosts, sizes, services or errors. */
export type Health = { status: "ok" | "degraded" | "down"; database: "ok" | "down"; ingest: "ok" | "stale" | "none" | "unknown" };

export async function checkHealth(load = loadIngest): Promise<Health> {
  try {
    const ingest = ingestState(await load());
    return { status: ingest === "stale" ? "degraded" : "ok", database: "ok", ingest };
  } catch {
    return { status: "down", database: "down", ingest: "unknown" };
  }
}

let cached: { value: Promise<Health>; until: number } | undefined;
/** checkHealth, at most once per 10 s per process however many requests come in (they share one promise). */
export function health(now = Date.now(), check: () => Promise<Health> = checkHealth): Promise<Health> {
  if (!cached || cached.until <= now) cached = { value: check(), until: now + 10_000 };
  return cached.value;
}

// --- Disk ---

export type Disk = { name: string; free: number; total: number };
export const loadDisks = () =>
  query<Disk>(`SELECT name, free_space AS free, total_space AS total FROM system.disks WHERE NOT is_remote AND total_space > 0 ORDER BY name ${MAX_TIME}`, {}, TIMEOUT);

/** disk_low fires below DISK_LOW and resolves only at DISK_OK, so it does not flap around one limit. */
export const DISK_LOW = { pct: 10, bytes: 5e9 };
export const DISK_OK = { pct: 12, bytes: 6e9 };
export const freePct = (d: Disk) => (d.free * 100) / d.total;
export const diskBelow = (d: Disk, limit: typeof DISK_LOW) => freePct(d) < limit.pct || d.free < limit.bytes;

/** "4.2 GB" (decimal units, from kB up: "byte" has no short form in Korean). */
export function formatBytes(n: number, locale: string): string {
  const units = ["kilobyte", "megabyte", "gigabyte", "terabyte"];
  const i = Math.min(units.length, Math.max(1, Math.floor(Math.log10(n) / 3)));
  return new Intl.NumberFormat(locale, { style: "unit", unit: units[i - 1], maximumFractionDigits: 1 }).format(n / 1000 ** i);
}

// --- Status page ---

/** `oldest` = unix s, 0 when the table's parts carry no time (settings tables). */
export type TableRow = { name: string; rows: number; bytes: number; oldest: number; now: number };
const TABLES_SQL = `
SELECT table AS name, sum(rows) AS rows, sum(bytes_on_disk) AS bytes, toUnixTimestamp(minIf(min_time, toUnixTimestamp(min_time) > 0)) AS oldest, toUnixTimestamp(now()) AS now
FROM system.parts
WHERE database = currentDatabase() AND active AND (startsWith(table, 'otel_') OR startsWith(table, 'everscope_'))
GROUP BY table ORDER BY bytes DESC LIMIT 100
${MAX_TIME}`;

/** Raw bytes written per day, from what is stored now over the time it covers; undefined with under an hour of data. */
export function growthPerDay(tables: TableRow[]): number | undefined {
  // Daily partitions are dropped whole, so up to a day more than the TTL is stored; anything older is a sender's wrong clock.
  const spans = tables.filter((t) => t.name.startsWith("otel_") && t.oldest).map((t) => ({ bytes: t.bytes, sec: Math.min(t.now - t.oldest, RAW_TTL_SECONDS + 86400) }));
  if (!spans.some((s) => s.sec >= 3600)) return undefined;
  return spans.reduce((sum, s) => sum + (s.bytes * 86400) / Math.max(s.sec, 3600), 0);
}

/** Latest minute with Server spans in the rollup and in raw spans over the last 15 minutes (unix s, 0 = none). */
export type Freshness = { rollup: number; raw: number };
const FRESHNESS_SQL = `
SELECT (SELECT toUnixTimestamp(max(ts)) FROM ${ROLLUP_TABLE} WHERE ts >= now() - 900 AND ts <= now()) AS rollup,
  (SELECT toUnixTimestamp(toStartOfMinute(max(Timestamp))) FROM otel_traces WHERE SpanKind = 'Server' AND Timestamp >= now() - 900 AND Timestamp <= now()) AS raw
${MAX_TIME}`;

/** Rollup vs raw spans: "idle" = no raw spans to compare with, "lag" = more than a minute behind. */
export const rollupState = (f: Freshness | undefined): "unread" | "idle" | "missing" | "lag" | "ok" =>
  !f ? "unread" : !f.raw ? "idle" : !f.rollup ? "missing" : f.raw - f.rollup > 60 ? "lag" : "ok";

/** Each part is undefined when it could not be read, so the page renders with ClickHouse down. */
export async function loadStatus() {
  const read = <T>(p: Promise<T>) => p.catch(() => undefined);
  const [ingest, disks, tables, freshness] = await Promise.all([
    read(loadIngest()),
    read(loadDisks()),
    read(query<TableRow>(TABLES_SQL, {}, TIMEOUT)),
    read(query<Freshness>(FRESHNESS_SQL, {}, TIMEOUT).then((r) => r[0])),
  ]);
  return { ingest, disks, tables, freshness };
}

/** The alert scheduler's last finished evaluation: `at` = unix ms when it started, `everySec` = its interval. */
export type SchedulerRun = { at: number; ms: number; ok: boolean; everySec: number };
/** `now` = unix s. A run may take a while (30 s query timeouts), so late means two whole intervals plus that. */
export const schedulerState = (run: SchedulerRun | undefined, now: number): "never" | "failed" | "late" | "ok" =>
  !run ? "never" : !run.ok ? "failed" : now - run.at / 1000 > 2 * run.everySec + 60 ? "late" : "ok";
// On globalThis: the scheduler (instrumentation.ts) and the pages are bundled separately.
// shortcut: in-process state, so it is empty after a restart until the first run and each replica shows its own; store it in ClickHouse if that matters.
const g = globalThis as { __everscopeAlertRun?: SchedulerRun };
export const recordRun = (run: SchedulerRun) => void (g.__everscopeAlertRun = run);
export const lastRun = () => g.__everscopeAlertRun;
