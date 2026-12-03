// Pure status rules for the dashboard (kept free of React/DB so node:test can import them).
import { INSTANCE_STALE_SEC } from "../../../lib/scope.ts";

export type Status = "normal" | "warning" | "critical";
export type InstanceStatus = Status | "noData";
export type InstanceRow = { service: string; id: string; n: number; e: number; p95: number; ago: number };

/** Critical thresholds; exported so alert cards can state the rule they crossed. */
export const CRITICAL = { errorPct: 5, p95: 2000 };

export function status(errorPct: number, p95: number): Status {
  if (errorPct >= CRITICAL.errorPct || p95 >= CRITICAL.p95) return "critical";
  if (errorPct >= 1 || p95 >= 1000) return "warning";
  return "normal";
}

export const RANK: Record<InstanceStatus, number> = { critical: 0, warning: 1, normal: 2, noData: 3 };

export function instanceStatus(r: InstanceRow): InstanceStatus {
  if (r.ago > INSTANCE_STALE_SEC) return "noData";
  return status(r.n ? (r.e * 100) / r.n : 0, r.p95);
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
