// URL rules for the header's service > instance selector (pure, so it can be unit-tested).
import { parseScope, setInstances, type Scope } from "../../../lib/scope.ts";

type Params = { get(k: string): string | null; getAll(k: string): string[]; toString(): string };

const SERVICE_PATH = /^\/[^/]+\/services\/([^/]+)/;
// Pages that take the scope as ?service=&instance= (active has no sub-pages; the list page is the first segment; /errors/<id>, /traces/<id>, /endpoints/<id>, /slo/<id>, /alerts/settings, /alerts/channels are sub-pages).
const SCOPED_PATH = /^\/[^/]+\/(logs|errors|calls|traces|endpoints|slo|alerts|active)(\/|$)/;
export type ScopedPage = "logs" | "errors" | "calls" | "traces" | "endpoints" | "slo" | "alerts" | "active";
// Pages that take an absolute ?from=&to= window (SLO and alerts use fixed windows; active is always now).
const WINDOWED: ScopedPage[] = ["logs", "errors", "calls", "traces", "endpoints"];

/** Copy ?from=&to= (the time window is not tied to a scope); each page re-validates them. */
function keepWindow(q: URLSearchParams, sp: Pick<Params, "get">) {
  const from = sp.get("from");
  const to = sp.get("to");
  if (from && to) {
    q.set("from", from);
    q.set("to", to);
  }
}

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
    if (pathname !== list && WINDOWED.includes(scoped[1] as ScopedPage)) keepWindow(q, sp);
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
  if (SERVICE_PATH.test(pathname)) keepWindow(q, sp);
  setInstances(q, instances);
  const s = q.toString();
  return `${base}/services/${encodeURIComponent(next.service)}${s ? `?${s}` : ""}`;
}

/**
 * Sidebar link to a scoped page (logs, errors, calls, traces, endpoints, slo, alerts, active) carrying the current service and
 * instances, and the current absolute time window (`sp`) to the pages that take one.
 */
export function scopedHref(locale: string, page: ScopedPage, scope: Scope, sp?: Pick<Params, "get">): string {
  const q = new URLSearchParams();
  if (scope.service) {
    q.set("service", scope.service);
    setInstances(q, scope.instances);
  }
  if (sp && WINDOWED.includes(page)) keepWindow(q, sp);
  const s = q.toString();
  return `/${locale}/${page}${s ? `?${s}` : ""}`;
}
