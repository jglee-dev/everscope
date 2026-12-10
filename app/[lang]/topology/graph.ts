// Pure topology transforms (rows -> graph) and the layered layout; free of React/DB so node:test can import them.
import { cardStatus, instanceStatus, limitsFor, RANK, status, type InstanceRow, type InstanceStatus, type Status, type Thresholds } from "../_dashboard/instances.ts";

export const RANGES = { "5m": 300, "15m": 900, "1h": 3600 } as const;
export type Range = keyof typeof RANGES;
export const parseRange = (v: unknown): Range => (typeof v === "string" && v in RANGES ? (v as Range) : "5m");

/** total = 1: per-callee aggregate over all its Server spans; otherwise one caller -> callee pair ('' = no parent = external). */
export type EdgeRow = { source: string; target: string; total: number; n: number; e: number; p95: number };
export type DbRow = { source: string; system: string; db: string; n: number; e: number; p95: number };
/** Caller Client spans with no callee Server span (DNS failure, refused, timeout); target = peer.service or host. */
export type LostRow = { source: string; target: string; n: number; e: number; p95: number };

export type Inst = { id: string; status: InstanceStatus; err: number; p95: number };
export type Node = {
  id: string;
  kind: "external" | "service" | "db";
  name: string;
  tps: number;
  err: number;
  p95: number;
  status: Status;
  instances: Inst[];
};
export type Edge = { from: string; to: string; tps: number; err: number; p95: number; status: Status };

export const EXTERNAL = "ext";
export const serviceId = (name: string) => `svc:${name}`;
const pct = (e: number, n: number) => (n ? (e * 100) / n : 0);


/** The callee instance to blame: the worst live one, only if it is actually unhealthy (instances arrive sorted). */
export const culprit = (insts: Inst[]) => insts.find((i) => i.status === "critical" || i.status === "warning");

/** `rules` = per-service critical thresholds (alert-rule overrides); missing services use the defaults. */
export function buildGraph(rows: EdgeRow[], dbRows: DbRow[], instRows: InstanceRow[], seconds: number, lost: LostRow[] = [], rules = new Map<string, Thresholds>()) {
  const nodes = new Map<string, Node>();
  const edges: Edge[] = [];
  const empty = () => ({ tps: 0, err: 0, p95: 0, status: "normal" as Status, instances: [] });
  const service = (name: string) => {
    const id = serviceId(name);
    if (!nodes.has(id)) nodes.set(id, { id, kind: "service", name, ...empty() });
    return nodes.get(id)!;
  };
  const edge = (from: string, to: string, r: { n: number; e: number; p95: number }, limits?: Thresholds) => {
    const err = pct(r.e, r.n);
    edges.push({ from, to, tps: r.n / seconds, err, p95: r.p95, status: status(err, r.p95, limits) });
  };

  for (const r of rows.filter((r) => r.total)) Object.assign(service(r.target), { tps: r.n / seconds, err: pct(r.e, r.n), p95: r.p95 });
  for (const r of instRows) {
    const s = service(r.service);
    s.instances.push({ id: r.id, status: instanceStatus(r, limitsFor(rules, r.service)), err: pct(r.e, r.n), p95: r.p95 });
  }
  for (const s of nodes.values()) {
    s.instances.sort((a, b) => RANK[a.status] - RANK[b.status] || b.err - a.err || b.p95 - a.p95 || a.id.localeCompare(b.id));
    s.status = cardStatus(status(s.err, s.p95, limitsFor(rules, s.name)), s.instances).status;
  }

  // Calls that never reached the callee are only visible on the caller side: add them to the caller -> callee pair,
  // resolving a host name through the known instance ids (unknown hosts become their own node).
  const pairs = new Map<string, { source: string; target: string; n: number; e: number; p95: number }>();
  for (const r of rows) if (!r.total) pairs.set(`${r.source}>${r.target}`, { ...r });
  const owner = new Map(instRows.map((r) => [r.id, r.service]));
  for (const r of lost) {
    const target = nodes.has(serviceId(r.target)) ? r.target : (owner.get(r.target) ?? r.target);
    const p = pairs.get(`${r.source}>${target}`);
    if (p) Object.assign(p, { n: p.n + r.n, e: p.e + r.e });
    else pairs.set(`${r.source}>${target}`, { ...r, target });
  }
  for (const r of pairs.values()) {
    if (r.source === r.target) continue; // self-calls are not edges
    // An edge is graded by its callee's thresholds (its latency and errors are the callee's); DB edges use the defaults.
    const limits = limitsFor(rules, r.target);
    if (r.source === "") {
      if (!nodes.has(EXTERNAL)) nodes.set(EXTERNAL, { id: EXTERNAL, kind: "external", name: "", ...empty() });
      edge(EXTERNAL, service(r.target).id, r, limits);
    } else edge(service(r.source).id, service(r.target).id, r, limits);
  }
  for (const r of dbRows) {
    // An in-memory DB (db '') is private to its service: never merge two services into one node.
    const id = `db:${r.system}/${r.db || `@${r.source}`}`;
    if (!nodes.has(id)) nodes.set(id, { id, kind: "db", name: r.db ? `${r.db} (${r.system})` : `${r.system.toUpperCase()} DB`, ...empty() });
    edge(service(r.source).id, id, r);
  }
  // External, DB and unreachable-host nodes have no spans of their own: show the traffic and worst status of their edges.
  for (const n of nodes.values()) {
    if (n.kind === "service" && (n.tps || n.instances.length)) continue;
    const mine = edges.filter((e) => e.from === n.id || e.to === n.id);
    n.tps = mine.reduce((s, e) => s + e.tps, 0);
    if (n.kind !== "external") n.status = mine.map((e) => e.status).sort((a, b) => RANK[a] - RANK[b])[0] ?? "normal";
  }

  const order = { external: 0, service: 1, db: 2 };
  const list = [...nodes.values()].sort((a, b) => order[a.kind] - order[b.kind] || a.name.localeCompare(b.name));
  // Worst first (the page preselects edges[0]): edge status, then the callee's status (raised by its worst instance),
  // then failed calls per second rather than error %, so 1 failed health check out of 20 doesn't outrank real traffic.
  const callee = (e: Edge) => RANK[nodes.get(e.to)!.status];
  edges.sort((a, b) => RANK[a.status] - RANK[b.status] || callee(a) - callee(b) || b.err * b.tps - a.err * a.tps || b.p95 - a.p95);
  return { nodes: list, edges };
}

export type Box = { id: string; h: number; last?: boolean };
export type Pos = { x: number; y: number; rank: number };

/**
 * Layered left-to-right layout. rank = longest path from the roots (cycles broken by dropping DFS back edges),
 * `last` nodes (databases) share the final rank, columns are ordered by the mean row of their callers to cut crossings,
 * and each column is stacked with `gap` and centred vertically. Deterministic for a given node order.
 */
export function layout(boxes: Box[], links: { from: string; to: string }[], colW: number, gap: number) {
  const ids = boxes.map((b) => b.id);
  const known = new Set(ids);
  const out = new Map(ids.map((id) => [id, [] as string[]]));
  for (const l of links) if (l.from !== l.to && known.has(l.from) && known.has(l.to)) out.get(l.from)!.push(l.to);

  // DFS from the roots first (then whatever is left, i.e. pure cycles); an edge to a node still on the stack closes a cycle.
  const preds = new Map(ids.map((id) => [id, [] as string[]]));
  const state = new Map<string, 1 | 2>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const to of out.get(id)!) {
      if (state.get(to) === 1) continue;
      preds.get(to)!.push(id);
      if (!state.has(to)) visit(to);
    }
    state.set(id, 2);
  };
  const hasIn = new Set([...out.values()].flat());
  for (const id of [...ids.filter((id) => !hasIn.has(id)), ...ids]) if (!state.has(id)) visit(id);

  const rank = new Map<string, number>();
  const rankOf = (id: string): number => {
    if (!rank.has(id)) rank.set(id, Math.max(-1, ...preds.get(id)!.map(rankOf)) + 1);
    return rank.get(id)!;
  };
  const last = new Set(boxes.filter((b) => b.last).map((b) => b.id));
  const lastRank = Math.max(-1, ...ids.filter((id) => !last.has(id)).map(rankOf)) + 1;
  for (const id of ids) rank.set(id, last.has(id) ? lastRank : rankOf(id));

  const cols: Box[][] = [];
  for (const b of boxes) (cols[rank.get(b.id)!] ??= []).push(b);
  const row = new Map<string, number>();
  for (const col of cols) {
    if (!col) continue;
    const mean = (id: string) => {
      const p = preds.get(id)!.filter((q) => row.has(q));
      return p.length ? p.reduce((s, q) => s + row.get(q)!, 0) / p.length : -1;
    };
    // Array.sort is stable, so ties keep the input order.
    col.sort((a, b) => mean(a.id) - mean(b.id));
    col.forEach((b, i) => row.set(b.id, i));
  }

  const heights = cols.map((c) => (c ?? []).reduce((s, b) => s + b.h, 0) + gap * Math.max(0, (c ?? []).length - 1));
  const height = Math.max(0, ...heights);
  const pos = new Map<string, Pos>();
  cols.forEach((col, r) => {
    let y = (height - heights[r]) / 2;
    for (const b of col ?? []) {
      pos.set(b.id, { x: r * colW, y, rank: r });
      y += b.h + gap;
    }
  });
  return { pos, ranks: cols.length, height };
}
