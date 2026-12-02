// URL rules for the header's service > instance selector (pure, so it can be unit-tested).
import { parseScope, type Scope } from "../../../lib/scope.ts";

type Params = { get(k: string): string | null; toString(): string };

const SERVICE_PATH = /^\/[^/]+\/services\/([^/]+)/;
const LOGS_PATH = /^\/[^/]+\/logs(\/|$)/;

/** The scope the current page shows: service from /services/<s> or ?service, instance from ?instance. */
export function currentScope(pathname: string, sp: Params): Scope {
  const m = pathname.match(SERVICE_PATH);
  const { service, instance } = parseScope(sp);
  return { service: m ? decodeURIComponent(m[1]) : service, instance };
}

/** Where to go when the selector changes to `next`. */
export function scopeHref(pathname: string, sp: Params, next: Scope): string {
  const base = `/${pathname.split("/")[1]}`;
  const instance = next.service ? next.instance : undefined;

  if (LOGS_PATH.test(pathname)) {
    const q = new URLSearchParams(sp.toString());
    q.delete("before"); // paging cursor belongs to the old result set
    for (const [k, v] of [["service", next.service], ["instance", instance]] as const) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    const s = q.toString();
    return `${pathname}${s ? `?${s}` : ""}`;
  }

  if (!next.service) return base;
  const q = new URLSearchParams();
  const range = SERVICE_PATH.test(pathname) ? sp.get("range") : null;
  if (range) q.set("range", range);
  if (instance) q.set("instance", instance);
  const s = q.toString();
  return `${base}/services/${encodeURIComponent(next.service)}${s ? `?${s}` : ""}`;
}

/** Logs link carrying the current scope (the sidebar uses this). */
export function logsHref(locale: string, scope: Scope): string {
  const q = new URLSearchParams();
  if (scope.service) q.set("service", scope.service);
  if (scope.service && scope.instance) q.set("instance", scope.instance);
  const s = q.toString();
  return `/${locale}/logs${s ? `?${s}` : ""}`;
}
