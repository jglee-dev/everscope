// Service / instance scope shared by every screen. An instance is identified by the OTel resource
// attribute service.instance.id (set per process; in Kubernetes usually the pod name).

/** SQL expression for the instance id; works on otel_traces, otel_logs and otel_metrics_* (all have ResourceAttributes). */
export const INSTANCE_COL = "ResourceAttributes['service.instance.id']";

export type Scope = { service?: string; instance?: string };

const clean = (v: string | string[] | null | undefined) => {
  const s = (Array.isArray(v) ? v[0] : v)?.trim();
  return s ? s.slice(0, 200) : undefined;
};

/** Read ?instance= (and ?service= where the service is not in the path). Instance without service is dropped. */
export function parseScope(sp: { get(k: string): string | null } | Record<string, string | string[] | undefined>): Scope {
  const get = (k: string) => ("get" in sp && typeof sp.get === "function" ? sp.get(k) : (sp as Record<string, string | string[] | undefined>)[k]);
  const service = clean(get("service") as string | string[] | null | undefined);
  const instance = clean(get("instance") as string | string[] | null | undefined);
  return { service, instance };
}

/**
 * WHERE fragment (starting with " AND ...", or "") + bound params for a scope. Values are never interpolated.
 * Use the param names service/instance; pass `service` here only if the caller has not already filtered on it.
 */
export function scopeWhere(scope: Scope): { sql: string; params: Record<string, string> } {
  let sql = "";
  const params: Record<string, string> = {};
  if (scope.service) {
    sql += " AND ServiceName = {service:String}";
    params.service = scope.service;
  }
  if (scope.instance) {
    sql += ` AND ${INSTANCE_COL} = {instance:String}`;
    params.instance = scope.instance;
  }
  return { sql, params };
}

/** Instances not seen for this long are shown as "no data" (down or replaced). */
export const INSTANCE_STALE_SEC = 60;
