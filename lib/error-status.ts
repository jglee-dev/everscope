// Error group triage (resolve / ignore / assign): table, form validation, save and read SQL.
// Derived state (open / resolved / regressed / ignored) is errorState() in ./errors.ts.
// No next/* or "@/" imports so node:test and scripts/db-migrate.ts can load it.
import { exec, query, type Param } from "./clickhouse.ts";
import { isGroupId, occurrencesSql } from "./errors.ts";
import { RAW_TTL_SECONDS } from "./rollups.ts";

// One row per change, kept as history: (id, updated) is the sorting key, so merges only drop exact duplicates.
// The current status of a group is its newest row (argMax on updated); no row = open.
const STATUS_DDL = `
CREATE TABLE IF NOT EXISTS everscope_error_status (
  id String, service String, status LowCardinality(String), assignee String,
  resolved_at DateTime64(3), updated DateTime64(3), updated_by String
) ENGINE = ReplacingMergeTree(updated) ORDER BY (id, updated)`;

let ready = false;
/** Create the table if missing (pages, the action, the alert scheduler and db:migrate call this). */
export async function ensureErrorStatusTable(): Promise<void> {
  if (ready) return;
  await exec(STATUS_DDL);
  ready = true;
}

export const STATUSES = ["open", "resolved", "ignored"] as const;
export type Status = (typeof STATUSES)[number];

/** Latest stored row per group: `st` CTE with id, service, status, assignee, resolved_at (the table only holds triaged groups). */
export const statusCte = (having = "") => `st AS (
  SELECT id, argMax(service, updated) AS service, argMax(status, updated) AS status, argMax(assignee, updated) AS assignee,
    argMax(resolved_at, updated) AS resolved_at
  FROM everscope_error_status GROUP BY id${having}
)`;

/** One stored version; times are unix ms (resolvedAt 0 = not resolved). */
export type StatusRow = { status: Status; assignee: string; resolvedAt: number; updated: number; updatedBy: string };

/** History of a group, newest first; the first row is the current status. */
export const HISTORY_LIMIT = 20;
export const loadStatusHistory = (id: string, limit = HISTORY_LIMIT) =>
  query<StatusRow>(
    `SELECT status, assignee, toUnixTimestamp64Milli(resolved_at) AS resolvedAt, toUnixTimestamp64Milli(updated) AS updated, updated_by AS updatedBy
     FROM everscope_error_status WHERE id = {id:String} ORDER BY updated DESC LIMIT {limit:UInt32}`,
    { id, limit },
  );

/** Form ops: a new status, or "assign" (new assignee, status kept). */
export const OPS = [...STATUSES, "assign"] as const;
export type Op = (typeof OPS)[number];
export type StatusInput = { id: string; service: string; op: Op; assignee: string };
export type StatusError = "id" | "service" | "op" | "assignee";

/** Validate the triage form. `users` = enabled usernames (an assignee must be one of them, or empty = unassigned). */
export function parseStatusForm(
  form: { get(k: string): unknown },
  users: ReadonlySet<string>,
): { ok: true; value: StatusInput } | { ok: false; error: StatusError } {
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v.trim() : "";
  };
  const id = str("id");
  if (!isGroupId(id)) return { ok: false, error: "id" };
  const service = str("service");
  if (!service || service.length > 200) return { ok: false, error: "service" };
  const op = str("op");
  if (!(OPS as readonly string[]).includes(op)) return { ok: false, error: "op" };
  const assignee = str("assignee");
  if (op === "assign" && assignee && !users.has(assignee)) return { ok: false, error: "assignee" };
  return { ok: true, value: { id, service, op: op as Op, assignee } };
}

/**
 * INSERT of the next version from a validated form and the current row (`cur`, undefined = never triaged).
 * A status change keeps the assignee, "assign" keeps the status; resolved_at is set when resolving, kept while resolved, else 0.
 * shortcut: read-modify-write, so two admins changing the same group at the same instant can lose one change; fine for a handful of admins.
 */
export function saveStatusSql(v: StatusInput, cur: StatusRow | undefined, user: string): { sql: string; params: Record<string, Param> } {
  const status = v.op === "assign" ? (cur?.status ?? "open") : v.op;
  const assignee = v.op === "assign" ? v.assignee : (cur?.assignee ?? "");
  const resolvedAt = v.op === "resolved" ? "now64(3)" : "fromUnixTimestamp64Milli({resolvedAt:Int64})";
  return {
    sql: `INSERT INTO everscope_error_status (id, service, status, assignee, resolved_at, updated, updated_by)
      SELECT {id:String}, {service:String}, {status:String}, {assignee:String}, ${resolvedAt}, now64(3), {user:String}`,
    params: { id: v.id, service: v.service, status, assignee, ...(v.op !== "resolved" && { resolvedAt: status === "resolved" ? (cur?.resolvedAt ?? 0) : 0 }), user },
  };
}

/** Per resolved group: its latest occurrence (unix ms, 0 = none) and type, and seconds since it. The alert scheduler's error_regressed input. */
export type ResolvedGroup = { id: string; service: string; status: Status; resolvedAt: number; last: number; type: string; ago: number };

// Raw spans of the services with resolved groups, since the earliest resolve and within raw retention.
// shortcut: a group resolved long ago that never comes back keeps the scan at up to 72h per tick; fine while errors are few.
export const RESOLVED_SQL = `
WITH ${statusCte(" HAVING status = 'resolved'")},
${occurrencesSql(" AND ServiceName IN (SELECT service FROM st)", "Timestamp >= now() - {since:UInt32} AND Timestamp > (SELECT min(resolved_at) FROM st)")},
o AS (SELECT fp, max(ts) AS last, argMax(type, ts) AS type FROM occ WHERE fp IN (SELECT id FROM st) GROUP BY fp)
SELECT st.id AS id, st.service AS service, st.status AS status, toUnixTimestamp64Milli(st.resolved_at) AS resolvedAt,
  if(o.fp = '', 0, toUnixTimestamp64Milli(o.last)) AS last, o.type AS type, if(o.fp = '', 0, dateDiff('second', o.last, now64(3))) AS ago
FROM st LEFT JOIN o ON o.fp = st.id`;

export const loadResolvedGroups = () => query<ResolvedGroup>(RESOLVED_SQL, { since: RAW_TTL_SECONDS });
