// Per-service alert rule settings: table, form validation, load and save SQL.
// No next/* or "@/" imports so node:test and scripts/db-migrate.ts can load it.
import { exec, query, type Param } from "./clickhouse.ts";
import { ALERTS_DDL } from "./alert-history.ts";
import { DEFAULT_RULES, type RuleSettings } from "./alerts.ts";
import type { SpanSource } from "./rollups.ts";

// One row per save; the newest per service wins (FINAL). NULL thresholds = use the default.
const RULES_DDL = `
CREATE TABLE IF NOT EXISTS everscope_alert_rules (
  service String,
  error_pct Nullable(Float64), p95 Nullable(Float64), min_sample Nullable(UInt32),
  service_critical Bool, instance_down Bool, muted_until DateTime,
  updated DateTime64(3), updated_by String
) ENGINE = ReplacingMergeTree(updated) ORDER BY service`;

let ready = false;
/** Create the alert tables if missing (page, server action, scheduler and db:migrate all call this). */
export async function ensureAlertTables(): Promise<void> {
  if (ready) return;
  await exec(ALERTS_DDL);
  await exec(RULES_DDL);
  // Added later: rows saved before it keep the rule on.
  await exec("ALTER TABLE everscope_alert_rules ADD COLUMN IF NOT EXISTS error_regressed Bool DEFAULT true AFTER instance_down");
  await exec("ALTER TABLE everscope_alert_rules ADD COLUMN IF NOT EXISTS anomaly Bool DEFAULT true AFTER error_regressed");
  ready = true;
}

/** mutedUntil at or past this = muted until unmuted (2100-01-01; DateTime ends in 2106). */
export const FOREVER = 4102444800;

export type RuleRow = {
  service: string; errorPct: number | null; p95: number | null; minSample: number | null;
  serviceCritical: boolean; instanceDown: boolean; errorRegressed: boolean; anomaly: boolean; mutedUntil: number; updated: number; updatedBy: string;
  /** Muted now, by ClickHouse's clock. */
  muted: boolean;
};

export const RULES_SQL = `
SELECT service, error_pct AS errorPct, p95, min_sample AS minSample, service_critical AS serviceCritical, instance_down AS instanceDown,
  error_regressed AS errorRegressed, anomaly, toUnixTimestamp(muted_until) AS mutedUntil, toBool(muted_until > now()) AS muted, toUnixTimestamp64Milli(updated) AS updated, updated_by AS updatedBy
FROM everscope_alert_rules FINAL
ORDER BY service
LIMIT 10000`;

export const loadRuleRows = () => query<RuleRow>(RULES_SQL);

/** Services seen in the last 24 hours from spans (`src` = serviceSource(86400)), logs or gauges: the rows of the settings page. */
export const servicesSeenSql = (src: SpanSource) => `
SELECT service FROM (
  SELECT DISTINCT ServiceName AS service FROM ${src.table} WHERE ${src.where} AND ${src.ts} >= now() - INTERVAL 1 DAY
  UNION DISTINCT SELECT DISTINCT ServiceName FROM otel_logs WHERE Timestamp >= now() - INTERVAL 1 DAY
  UNION DISTINCT SELECT DISTINCT ServiceName FROM otel_metrics_gauge WHERE TimeUnix >= now() - INTERVAL 1 DAY
)
WHERE service != ''
ORDER BY service
LIMIT 500`;

/** Effective settings per service: each override falls back to its default. */
export function toSettings(rows: RuleRow[]): Map<string, RuleSettings> {
  return new Map(
    rows.map((r) => [
      r.service,
      {
        errorPct: r.errorPct ?? DEFAULT_RULES.errorPct,
        p95: r.p95 ?? DEFAULT_RULES.p95,
        minSample: r.minSample ?? DEFAULT_RULES.minSample,
        serviceCritical: r.serviceCritical,
        instanceDown: r.instanceDown,
        errorRegressed: r.errorRegressed,
        anomaly: r.anomaly,
        mutedUntil: r.mutedUntil,
      },
    ]),
  );
}

export const MUTES = ["keep", "off", "1h", "4h", "24h", "forever"] as const;
export type Mute = (typeof MUTES)[number];

/** SQL for the new muted_until per choice (whitelisted: the choice is user input). */
const MUTE_SQL: Record<Mute, string> = {
  keep: "(SELECT argMax(muted_until, updated) FROM everscope_alert_rules WHERE service = {service:String})",
  off: "toDateTime(0)",
  "1h": "now() + INTERVAL 1 HOUR",
  "4h": "now() + INTERVAL 4 HOUR",
  "24h": "now() + INTERVAL 24 HOUR",
  forever: `toDateTime(${FOREVER})`,
};

export type RuleInput = {
  service: string; errorPct: number | null; p95: number | null; minSample: number | null;
  serviceCritical: boolean; instanceDown: boolean; errorRegressed: boolean; anomaly: boolean; mute: Mute;
};
export type RuleError = "service" | "errorPct" | "p95" | "minSample" | "mute";

/** Validate the settings form. An empty threshold means "use the default"; unchecked boxes are absent from FormData. */
export function parseRuleForm(form: { get(k: string): unknown }): { ok: true; value: RuleInput } | { ok: false; error: RuleError } {
  const str = (k: string) => {
    const v = form.get(k);
    return typeof v === "string" ? v.trim() : "";
  };
  const num = (k: string, min: number, max: number, int = false): number | null | undefined => {
    const s = str(k);
    if (!s) return null;
    const n = Number(s);
    return Number.isFinite(n) && n >= min && n <= max && (!int || Number.isInteger(n)) ? n : undefined;
  };
  const service = str("service");
  if (!service || service.length > 200) return { ok: false, error: "service" };
  const errorPct = num("errorPct", 0.01, 100); // 0 would fire on every service with traffic and never resolve
  if (errorPct === undefined) return { ok: false, error: "errorPct" };
  const p95 = num("p95", 1, 600_000);
  if (p95 === undefined) return { ok: false, error: "p95" };
  const minSample = num("minSample", 1, 100_000, true);
  if (minSample === undefined) return { ok: false, error: "minSample" };
  const mute = str("mute") || "keep";
  if (!(MUTES as readonly string[]).includes(mute)) return { ok: false, error: "mute" };
  return {
    ok: true,
    value: { service, errorPct, p95, minSample, serviceCritical: form.get("serviceCritical") === "on", instanceDown: form.get("instanceDown") === "on",
      errorRegressed: form.get("errorRegressed") === "on", anomaly: form.get("anomaly") === "on", mute: mute as Mute },
  };
}

/** INSERT for a validated form; `user` is recorded as updated_by. */
export function saveRuleSql(v: RuleInput, user: string): { sql: string; params: Record<string, Param> } {
  const nullable = (n: number | null): Param => n ?? "\\N"; // \N = NULL in ClickHouse query parameters
  return {
    sql: `INSERT INTO everscope_alert_rules (service, error_pct, p95, min_sample, service_critical, instance_down, error_regressed, anomaly, muted_until, updated, updated_by)
      SELECT {service:String}, {errorPct:Nullable(Float64)}, {p95:Nullable(Float64)}, {minSample:Nullable(UInt32)},
        {serviceCritical:UInt8}, {instanceDown:UInt8}, {errorRegressed:UInt8}, {anomaly:UInt8}, ${MUTE_SQL[v.mute]}, now64(3), {user:String}`,
    params: {
      service: v.service,
      errorPct: nullable(v.errorPct),
      p95: nullable(v.p95),
      minSample: nullable(v.minSample),
      serviceCritical: Number(v.serviceCritical),
      instanceDown: Number(v.instanceDown),
      errorRegressed: Number(v.errorRegressed),
      anomaly: Number(v.anomaly),
      user,
    },
  };
}
