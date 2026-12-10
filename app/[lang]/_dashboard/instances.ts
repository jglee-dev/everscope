// Pure status rules for the dashboard (kept free of React/DB so node:test can import them).
import { INSTANCE_STALE_SEC } from "../../../lib/scope.ts";

export type Status = "normal" | "warning" | "critical";
export type InstanceStatus = Status | "noData";
export type InstanceRow = { service: string; id: string; n: number; e: number; p95: number; ago: number };

/** Default critical thresholds (alert-rule overrides replace them per service). */
export const CRITICAL = { errorPct: 5, p95: 2000 };
export type Thresholds = typeof CRITICAL;

/** A service's critical thresholds: its alert-rule override (muted or not: colours show health, not paging) or the default. */
export const limitsFor = (rules: Map<string, Thresholds>, service: string): Thresholds => rules.get(service) ?? CRITICAL;

// Warning scales with the limits (1% / 1000 ms for the defaults), so a raised override does not leave a service amber.
export function status(errorPct: number, p95: number, limits: Thresholds = CRITICAL): Status {
  if (errorPct >= limits.errorPct || p95 >= limits.p95) return "critical";
  if (errorPct >= limits.errorPct / 5 || p95 >= limits.p95 / 2) return "warning";
  return "normal";
}

export const RANK: Record<InstanceStatus, number> = { critical: 0, warning: 1, normal: 2, noData: 3 };

export function instanceStatus(r: InstanceRow, limits: Thresholds = CRITICAL): InstanceStatus {
  if (r.ago > INSTANCE_STALE_SEC) return "noData";
  return status(r.n ? (r.e * 100) / r.n : 0, r.p95, limits);
}

/**
 * Card status = the service aggregate, raised to its worst live instance (one bad instance can hide in a healthy average).
 * `culprit` is that instance when it is what made the card worse. Stale instances never raise it: they are usually replaced.
 */
export function cardStatus(service: Status, instances: { id: string; status: InstanceStatus }[]) {
  const worst = instances.filter((i) => i.status !== "noData").sort((a, b) => RANK[a.status] - RANK[b.status])[0];
  if (worst && RANK[worst.status] < RANK[service]) return { status: worst.status as Status, culprit: worst.id };
  return { status: service, culprit: undefined };
}
