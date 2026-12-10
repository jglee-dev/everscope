// URL rules for the header's service > instance selector (pure, so it can be unit-tested).
import { parseScope, setInstances, type Scope } from "../../../lib/scope.ts";

type Params = { get(k: string): string | null; getAll(k: string): string[]; toString(): string };

const SERVICE_PATH = /^\/[^/]+\/services\/([^/]+)/;
// Pages that take the scope as ?service=&instance= (the list page is the first segment; /errors/<id>, /traces/<id>, /endpoints/<id>, /slo/<id>, /alerts/settings are sub-pages).
const SCOPED_PATH = /^\/[^/]+\/(logs|errors|calls|traces|endpoints|slo|alerts)(\/|$)/;
export type ScopedPage = "logs" | "errors" | "calls" | "traces" | "endpoints" | "slo" | "alerts";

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

  const scoped = pathname.match(SCOPED_PATH);
  if (scoped) {
    // A detail page (e.g. one error group) belongs to its old scope: go back to the list with only the new scope.
    const list = `${base}/${scoped[1]}`;
    const q = new URLSearchParams(pathname === list ? sp.toString() : "");
    q.delete("before"); // paging cursor belongs to the old result set
    if (next.service !== sp.get("service")) q.delete("endpoint"); // a trace-search endpoint is one service's SpanName
    if (next.service) q.set("service", next.service);
    else q.delete("service");
    setInstances(q, instances);
    const s = q.toString();
    return `${list}${s ? `?${s}` : ""}`;
  }

  if (!next.service) return base;
  const q = new URLSearchParams();
  const range = SERVICE_PATH.test(pathname) ? sp.get("range") : null;
  if (range) q.set("range", range);
  setInstances(q, instances);
  const s = q.toString();
  return `${base}/services/${encodeURIComponent(next.service)}${s ? `?${s}` : ""}`;
}

/** Sidebar link to a scoped page (logs, errors, calls, traces, endpoints, slo, alerts) carrying the current service and instances. */
export function scopedHref(locale: string, page: ScopedPage, scope: Scope): string {
  const q = new URLSearchParams();
  if (scope.service) {
    q.set("service", scope.service);
    setInstances(q, scope.instances);
  }
  const s = q.toString();
  return `/${locale}/${page}${s ? `?${s}` : ""}`;
}
