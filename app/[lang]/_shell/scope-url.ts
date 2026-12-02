// URL rules for the header's service > instance selector (pure, so it can be unit-tested).
import { parseScope, setInstances, type Scope } from "../../../lib/scope.ts";

type Params = { get(k: string): string | null; getAll(k: string): string[]; toString(): string };

const SERVICE_PATH = /^\/[^/]+\/services\/([^/]+)/;
const LOGS_PATH = /^\/[^/]+\/logs(\/|$)/;

/** The scope the current page shows: service from /services/<s> or ?service, instances from repeated ?instance. */
export function currentScope(pathname: string, sp: Params): Scope {
  const m = pathname.match(SERVICE_PATH);
  const { service, instances } = parseScope(sp);
  return { service: m ? decodeURIComponent(m[1]) : service, instances };
}

/** Where to go when the selector changes to `next`. */
export function scopeHref(pathname: string, sp: Params, next: Partial<Scope>): string {
  const base = `/${pathname.split("/")[1]}`;
  const instances = next.service ? (next.instances ?? []) : [];

  if (LOGS_PATH.test(pathname)) {
    const q = new URLSearchParams(sp.toString());
    q.delete("before"); // paging cursor belongs to the old result set
    if (next.service) q.set("service", next.service);
    else q.delete("service");
    setInstances(q, instances);
    const s = q.toString();
    return `${pathname}${s ? `?${s}` : ""}`;
  }

  if (!next.service) return base;
  const q = new URLSearchParams();
  const range = SERVICE_PATH.test(pathname) ? sp.get("range") : null;
  if (range) q.set("range", range);
  setInstances(q, instances);
  const s = q.toString();
  return `${base}/services/${encodeURIComponent(next.service)}${s ? `?${s}` : ""}`;
}

/** Logs link carrying the current scope (the sidebar uses this). */
export function logsHref(locale: string, scope: Scope): string {
  const q = new URLSearchParams();
  if (scope.service) {
    q.set("service", scope.service);
    setInstances(q, scope.instances);
  }
  const s = q.toString();
  return `/${locale}/logs${s ? `?${s}` : ""}`;
}
