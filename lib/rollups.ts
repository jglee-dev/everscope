// 1-minute rollups of Server spans: otel_traces keeps 72h of raw spans, everscope_span_1m keeps 90 days
// of per-minute calls / errors / duration stats, so long ranges read ~1 row per minute instead of every span.
// No next/* or "@/" imports so node:test and scripts/db-migrate.ts can load it.
import { exec, query } from "./clickhouse.ts";
import { INSTANCE_COL } from "./scope.ts";
import type { TimeWindow } from "./time-window.ts";

export const ROLLUP_TABLE = "everscope_span_1m";
export const ROLLUP_MV = "everscope_span_1m_mv";
/** Raw span / log / metric retention (collector TTL). */
export const RAW_TTL_SECONDS = 72 * 3600;
/** Ranges longer than this read the rollup; shorter ones stay on raw spans (exact and freshest). */
export const RAW_MAX_SECONDS = 3600;
/** Rollup retention (the table's TTL below). */
export const ROLLUP_TTL_SECONDS = 90 * 86400;

// Service detail ranges. Bucket size scales with the range so each chart has ~30-100 points;
// rollup buckets must be whole minutes.
export const SERVICE_RANGES = {
  "15m": { seconds: 900, step: 30 },
  "1h": { seconds: 3600, step: 60 },
  "6h": { seconds: 21600, step: 300 },
  "24h": { seconds: 86400, step: 1200 },
  "7d": { seconds: 604800, step: 7200 },
} as const;
export type ServiceRange = keyof typeof SERVICE_RANGES;
/** Service page and endpoints windows: up to the longest range, as far back as the rollup keeps (raw-only parts clip to 72h). */
export const SERVICE_LIMITS = { max: SERVICE_RANGES["7d"].seconds, oldest: ROLLUP_TTL_SECONDS };

// Columns keep the raw names (ServiceName, SpanName) so WHERE clauses are shared with otel_traces.
// ORDER BY puts ts right after ServiceName: every query filters service + time range, instance/endpoint are optional.
// t-digest (not reservoir `quantiles`) because its states merge into a proper digest of the union, keeping
// tail accuracy when minutes are merged into 20-minute or 2-hour buckets; error is ~1% of rank, not of value.
const TABLE_DDL = `
CREATE TABLE ${ROLLUP_TABLE} (
  ts DateTime,
  ServiceName LowCardinality(String),
  instance LowCardinality(String),
  SpanName LowCardinality(String),
  calls SimpleAggregateFunction(sum, UInt64),
  errors SimpleAggregateFunction(sum, UInt64),
  dur_sum SimpleAggregateFunction(sum, UInt64),
  dur_max SimpleAggregateFunction(max, UInt64),
  dur_q AggregateFunction(quantilesTDigest(0.5, 0.95, 0.99), UInt64)
) ENGINE = AggregatingMergeTree
PARTITION BY toDate(ts)
ORDER BY (ServiceName, ts, instance, SpanName)
TTL ts + INTERVAL 90 DAY
SETTINGS ttl_only_drop_parts = 1`;

/** The rollup SELECT shared by the MV and the backfill; `cond` is a trusted constant condition on Timestamp. */
export function rollupSelect(cond: string): string {
  return `SELECT toStartOfMinute(Timestamp) AS ts, ServiceName, ${INSTANCE_COL} AS instance, SpanName,
  count() AS calls, countIf(StatusCode = 'Error') AS errors, sum(Duration) AS dur_sum, max(Duration) AS dur_max,
  quantilesTDigestState(0.5, 0.95, 0.99)(Duration) AS dur_q
FROM otel_traces
WHERE SpanKind = 'Server' AND ${cond}
GROUP BY ts, ServiceName, instance, SpanName`;
}

/** The MV only counts spans at or after `boundary` (unix s); the backfill counts everything before it. */
export const mvDdl = (boundary: number) =>
  `CREATE MATERIALIZED VIEW IF NOT EXISTS ${ROLLUP_MV} TO ${ROLLUP_TABLE} AS\n${rollupSelect(`Timestamp >= toDateTime(${boundary})`)}`;
export const backfillSql = (boundary: number) =>
  `INSERT INTO ${ROLLUP_TABLE}\n${rollupSelect(`Timestamp < toDateTime(${boundary})`)}`;

/** Read the boundary back from the MV definition (another process may have created the MV first). */
export function parseBoundary(createQuery: string): number | null {
  const m = /Timestamp >= toDateTime\((\d+)\)/.exec(createQuery);
  return m ? Number(m[1]) : null;
}

// Backfill waits this long past the boundary so batched/late spans timestamped before it have landed.
const GRACE_SEC = 30;
// A process that did not create the table backfills only if rows before B are still missing this long after B
// (the creator died before/while backfilling); before that, the creator may still be waiting or running.
const ORPHAN_SEC = 300;

// Boundary tradeoff: the MV sees inserts, but a span's Timestamp is not its insert time (SDK + collector batching).
// So the MV filters Timestamp >= B where B is a whole minute at least 30s after creation: no span with a future
// timestamp can have been inserted before the MV existed (assuming the CREATE finishes within those 30s), so the MV
// gets every span from B on, exactly once. The backfill counts Timestamp < B after waiting until B + GRACE_SEC.
// Known loss (bounded): a span timestamped before B but inserted more than GRACE_SEC after B is in neither
// (only very late spans; the boundary minute is otherwise exact). Producer clocks ahead of ClickHouse by more
// than the B lead could also put a few spans in neither.
// Backfill safety (rows with ts < B come only from the backfill, the MV writes ts >= B):
// - it runs under a fixed query_id, so ClickHouse refuses a second concurrent one and a retry can see it running
//   (an INSERT ... SELECT keeps running on the server after the HTTP client times out);
// - it first deletes rows with ts < B, so a retry after a failed or timed-out attempt replaces them, never adds;
// - the creating process backfills (CREATE without IF NOT EXISTS is the lock); others only after B + ORPHAN_SEC.
// shortcut: two processes recovering an orphaned table in the same instant could both insert if the first INSERT
// finishes before the second is submitted (ms window); rebuild (README) if counts ever look doubled.
// Schema changes are not applied to an existing table/MV (CREATE ... exists is a no-op): ALTER by hand or rebuild.
let createdHere = false; // survives retries within this process so a retry after a failure still backfills

async function backfill(boundary: number): Promise<number> {
  const id = `everscope_backfill_${boundary}`;
  const b = { b: boundary };
  const [{ running }] = await query<{ running: number }>(`SELECT count() AS running FROM system.processes WHERE query_id = {id:String}`, { id });
  if (running) throw new Error(`backfill ${id} is still running; checking again later`);
  const before = `SELECT count() AS rows FROM ${ROLLUP_TABLE} WHERE ts < toDateTime({b:UInt32})`;
  const [{ rows: partial }] = await query<{ rows: number }>(before, b);
  if (partial) await exec(`ALTER TABLE ${ROLLUP_TABLE} DELETE WHERE ts < toDateTime({b:UInt32}) SETTINGS mutations_sync = 1`, b);
  await exec(backfillSql(boundary), {}, { queryId: id, timeoutMs: 30 * 60_000 });
  const [{ rows }] = await query<{ rows: number }>(before, b);
  return rows;
}

export async function ensureRollups(log: (msg: string) => void = () => {}): Promise<void> {
  const [{ ok }] = await query<{ ok: number }>(`SELECT count() AS ok FROM system.tables WHERE database = currentDatabase() AND name = 'otel_traces'`);
  if (!ok) throw new Error("otel_traces does not exist yet (the collector creates it on first start)");

  try {
    await exec(TABLE_DDL);
    createdHere = true;
    log(`created ${ROLLUP_TABLE}`);
  } catch (err) {
    if (!/TABLE_ALREADY_EXISTS|Code: 57\b/.test((err as Error).message)) throw err;
  }

  const [{ next }] = await query<{ next: number }>(`SELECT toUnixTimestamp(toStartOfMinute(now() + 30)) + 60 AS next`);
  await exec(mvDdl(next));
  const [mv] = await query<{ q: string }>(
    `SELECT create_table_query AS q FROM system.tables WHERE database = currentDatabase() AND name = {name:String}`,
    { name: ROLLUP_MV },
  );
  const boundary = mv && parseBoundary(mv.q);
  if (!boundary) throw new Error(`${ROLLUP_MV} exists but has no Timestamp boundary; drop it and rerun`);

  if (!createdHere) {
    const [s] = await query<{ have: number; raw: number; orphan: number }>(
      `SELECT (SELECT count() FROM ${ROLLUP_TABLE} WHERE ts < toDateTime({b:UInt32})) AS have,
              (SELECT count() FROM (SELECT 1 FROM otel_traces WHERE SpanKind = 'Server' AND Timestamp < toDateTime({b:UInt32}) LIMIT 1)) AS raw,
              toUnixTimestamp(now()) >= {b:UInt32} + ${ORPHAN_SEC} AS orphan`,
      { b: boundary },
    );
    if (s.have || !s.raw) return;
    if (!s.orphan) return log("history backfill is pending in the process that created the table");
    log("no rollup rows before the MV boundary (creator stopped before backfilling); backfilling now");
  } else {
    const [{ wait }] = await query<{ wait: number }>(`SELECT {b:UInt32} + ${GRACE_SEC} - toUnixTimestamp(now()) AS wait`, { b: boundary });
    if (wait > 0) {
      log(`backfill waits ${wait}s for late spans before ${new Date(boundary * 1000).toISOString()}`);
      await new Promise((r) => setTimeout(r, wait * 1000));
    }
  }
  const rows = await backfill(boundary);
  createdHere = false;
  log(`backfilled ${rows} rollup rows before the MV boundary`);
}

/** Server start: never block or crash startup; retry with backoff, then every 5 min (otel_traces may not exist yet). */
export function startRollups(): void {
  const delays = [10, 30, 60, 120, 300];
  const attempt = (i: number) =>
    ensureRollups((m) => console.log(`[rollups] ${m}`)).catch((err: Error) => {
      const retry = delays[Math.min(i, delays.length - 1)];
      console.warn(`[rollups] setup failed: ${err.message.slice(0, 200)}; retrying in ${retry}s`);
      setTimeout(() => attempt(i + 1), retry * 1000).unref();
    });
  void attempt(0);
}

/** SQL pieces for Server-span stats from raw spans or the rollup. All are trusted constants. */
export type SpanSource = {
  rollup: boolean;
  table: string;
  where: string; // base condition (Server spans)
  ts: string;
  instance: string;
  calls: string;
  errors: string;
  avgMs: string;
  p95Ms: string;
  maxMs: string;
  first: string; // earliest / latest time seen (rollup: minute starts, latest pushed to the minute's end)
  last: string;
};

const RAW: SpanSource = {
  rollup: false,
  table: "otel_traces",
  where: "SpanKind = 'Server'",
  ts: "Timestamp",
  instance: INSTANCE_COL,
  calls: "count()",
  errors: "countIf(StatusCode = 'Error')",
  avgMs: "avg(Duration) / 1e6",
  p95Ms: "quantile(0.95)(Duration) / 1e6",
  maxMs: "max(Duration) / 1e6",
  first: "min(Timestamp)",
  last: "max(Timestamp)",
};

const ROLLUP: SpanSource = {
  rollup: true,
  table: ROLLUP_TABLE,
  where: "1",
  ts: "ts",
  instance: "instance",
  calls: "sum(calls)",
  errors: "sum(errors)",
  avgMs: "sum(dur_sum) / sum(calls) / 1e6",
  p95Ms: "quantilesTDigestMerge(0.5, 0.95, 0.99)(dur_q)[2] / 1e6",
  maxMs: "max(dur_max) / 1e6",
  first: "min(ts)",
  // shortcut: an instance's last minute counts as seen until that minute ends, so "no data" shows up to 60s late.
  last: "max(ts) + 60",
};

/** `w`: seconds ending now, or a time window; one that starts longer ago than raw retention needs the rollup even if short. */
export function spanSource(w: number | TimeWindow): SpanSource {
  const [seconds, age] = typeof w === "number" ? [w, w] : [w.seconds, w.now - w.from];
  return seconds > RAW_MAX_SECONDS || age > RAW_TTL_SECONDS ? ROLLUP : RAW;
}

let rollupSeen = false;
/** spanSource, but raw spans while the rollup table does not exist yet (setup failed or pending; raw covers 72h). */
export async function serviceSource(w: number | TimeWindow): Promise<SpanSource> {
  const src = spanSource(w);
  if (!src.rollup || rollupSeen) return src;
  const [{ n }] = await query<{ n: number }>(
    `SELECT count() AS n FROM system.tables WHERE database = currentDatabase() AND name = {name:String}`,
    { name: ROLLUP_TABLE },
  );
  rollupSeen = n > 0;
  return rollupSeen ? src : RAW;
}
