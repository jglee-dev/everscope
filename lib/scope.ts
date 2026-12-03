// Service / instance scope shared by every screen. An instance is identified by the OTel resource
// attribute service.instance.id (set per process; in Kubernetes usually the pod name).
// Several instances can be selected at once (an instance group): ?instance=a&instance=b.

/** SQL expression for the instance id; works on otel_traces, otel_logs and otel_metrics_* (all have ResourceAttributes). */
export const INSTANCE_COL = "ResourceAttributes['service.instance.id']";

export type Scope = { service?: string; instances: string[] };

/** Upper bound on selected instances (keeps URLs and IN lists small). */
export const MAX_INSTANCES = 50;

type Source = { getAll(k: string): string[] } | Record<string, string | string[] | undefined>;

function all(sp: Source, k: string): string[] {
  const raw = "getAll" in sp && typeof sp.getAll === "function" ? sp.getAll(k) : (sp as Record<string, string | string[] | undefined>)[k];
  const list = raw === undefined ? [] : Array.isArray(raw) ? raw : [raw];
  return [...new Set(list.map((s) => s.trim().slice(0, 200)).filter(Boolean))];
}

/** Read ?service= (where the service is not in the path) and every ?instance=. Order-preserving, deduped, capped. */
export function parseScope(sp: Source): Scope {
  return { service: all(sp, "service")[0], instances: all(sp, "instance").slice(0, MAX_INSTANCES) };
}

/**
 * WHERE fragment (starting with " AND ...", or "") + bound params. Values are never interpolated.
 * Pass `service` only if the caller has not already filtered on it. Param names: service, instances.
 * `instanceCol` is the instance id column (the span rollup stores it as `instance`).
 */
export function scopeWhere(scope: Partial<Scope>, instanceCol = INSTANCE_COL): { sql: string; params: Record<string, string | string[]> } {
  let sql = "";
  const params: Record<string, string | string[]> = {};
  if (scope.service) {
    sql += " AND ServiceName = {service:String}";
    params.service = scope.service;
  }
  if (scope.instances?.length) {
    sql += ` AND ${instanceCol} IN {instances:Array(String)}`;
    params.instances = scope.instances;
  }
  return { sql, params };
}

/** Append ?instance=… for each selected instance (keeps any existing params). */
export function setInstances(q: URLSearchParams, instances: string[]): URLSearchParams {
  q.delete("instance");
  for (const i of instances) q.append("instance", i);
  return q;
}

/** Instances not seen for this long are shown as "no data" (down or replaced). */
export const INSTANCE_STALE_SEC = 60;
