"use client";

import { useId, useState } from "react";
import Link from "next/link";
import FitPanel from "@/components/fit-panel";
import type { Dictionary } from "@/i18n/dictionary";
import type { Status } from "../_dashboard/instances";
import { culprit, layout, type Edge, type Node } from "./graph";

type T = Dictionary["topology"];
type Props = { nodes: Node[]; edges: Edge[]; locale: string; t: T };

// Geometry in SVG units; the SVG never renders narrower than its natural width, so text stays >= 11px.
const NODE_W = 164, BOX_H = 52, INST_H = 18, MAX_INST = 4, COL_W = 264, GAP = 28, PAD = 16;

const BOX: Record<Status, string> = {
  normal: "fill-white stroke-zinc-300 dark:fill-zinc-900 dark:stroke-zinc-600",
  warning: "fill-amber-50 stroke-amber-500 dark:fill-amber-950 dark:stroke-amber-500",
  critical: "fill-red-50 stroke-red-500 dark:fill-red-950 dark:stroke-red-500",
};
const STROKE: Record<Status, string> = {
  normal: "stroke-zinc-400 dark:stroke-zinc-500",
  warning: "stroke-amber-500",
  critical: "stroke-red-500",
};
const FILL: Record<Status, string> = {
  normal: "fill-zinc-400 dark:fill-zinc-500",
  warning: "fill-amber-500",
  critical: "fill-red-500",
};
const TEXT: Record<Status | "noData", string> = {
  normal: "fill-current",
  noData: "fill-current opacity-60",
  warning: "fill-amber-700 dark:fill-amber-400",
  critical: "fill-red-600 dark:fill-red-400",
};
const DOT: Record<Status | "noData", string> = {
  normal: "fill-emerald-500",
  noData: "fill-zinc-400",
  warning: "fill-amber-500",
  critical: "fill-red-500",
};
// Label halo in the page background so labels stay readable where they cross a line.
const HALO = { stroke: "var(--background)", strokeWidth: 4, paintOrder: "stroke", strokeLinejoin: "round" } as const;

const edgeKey = (e: Edge) => `${e.from}>${e.to}`;
const instLines = (n: Node) => (n.instances.length > MAX_INST ? MAX_INST + 1 : n.instances.length);
const nodeH = (n: Node) => BOX_H + (n.instances.length ? 10 + instLines(n) * INST_H : 0);

export default function TopologyMap({ nodes, edges, locale, t }: Props) {
  const id = useId();
  const [picked, setPicked] = useState<string>();
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const name = (n: Node) => (n.kind === "external" ? t.external : n.name);
  // The pick survives refreshes while it still exists; otherwise fall back to the worst edge.
  const sel = picked && (byId.has(picked) || edges.some((e) => edgeKey(e) === picked)) ? picked : edges[0] ? edgeKey(edges[0]) : nodes[0].id;

  const n1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const n2 = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const tps = (v: number) => (v < 1 ? n2 : n1).format(v);
  const ms = (v: number) => `${new Intl.NumberFormat(locale, { maximumFractionDigits: v < 10 ? 1 : 0 }).format(v)}ms`;
  const pct = (v: number) => new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 }).format(v / 100);

  const { pos, ranks, height } = layout(
    nodes.map((n) => ({ id: n.id, h: nodeH(n), last: n.kind === "db" })),
    edges,
    COL_W,
    GAP,
  );
  // Edges that skip a column arc over the map and edges back to an earlier column (cycles) loop under it,
  // so neither runs through the nodes in between; each kind reserves a lane.
  const span = (e: Edge) => pos.get(e.to)!.rank - pos.get(e.from)!.rank;
  const LANE = 56;
  const top = PAD + (edges.some((e) => span(e) > 1) ? LANE : 0);
  const width = PAD * 2 + (ranks - 1) * COL_W + NODE_W;
  const H = top + height + PAD + (edges.some((e) => span(e) < 1) ? LANE : 0);
  const at = (nid: string) => ({ x: pos.get(nid)!.x + PAD, y: pos.get(nid)!.y + top });
  const maxTps = Math.max(...edges.map((e) => e.tps), 1e-9);
  const lineW = (e: Edge) => 1.5 + 5 * Math.sqrt(e.tps / maxTps);

  // Spread the ends of edges that share a node side so arrowheads don't stack.
  const port = new Map<string, number>();
  const spread = (side: "from" | "to") => {
    const other = side === "from" ? "to" : "from";
    const groups = new Map<string, Edge[]>();
    for (const e of edges) if (span(e) <= 1) groups.set(e[side], [...(groups.get(e[side]) ?? []), e]);
    for (const g of groups.values()) {
      g.sort((a, b) => at(a[other]).y - at(b[other]).y);
      g.forEach((e, i) => port.set(`${side}:${edgeKey(e)}`, Math.max(-18, Math.min(18, (i - (g.length - 1) / 2) * 9))));
    }
  };
  spread("from");
  spread("to");

  const geometry = (e: Edge) => {
    const a = at(e.from), b = at(e.to);
    const s = span(e);
    // Arcs over the map leave and enter through the node tops, clear of the straight edges' side ports and labels.
    const [x1, y1, x2, y2] = s > 1
      ? [a.x + NODE_W / 2, a.y, b.x + NODE_W / 2, b.y - 1]
      : [a.x + NODE_W, a.y + BOX_H / 2 + port.get(`from:${edgeKey(e)}`)!, b.x - 1, b.y + BOX_H / 2 + port.get(`to:${edgeKey(e)}`)!];
    // Bezier control points at y = lane/0.75 put the curve's middle (where the labels sit) on that lane.
    const lane = s === 1 ? null : s > 1 ? (top - LANE / 2) / 0.75 - (y1 + y2) / 6 : (top + height + LANE / 2) / 0.75 - (y1 + y2) / 6;
    const [c1, c2] = lane === null ? [[(x1 + x2) / 2, y1], [(x1 + x2) / 2, y2]] : s > 1 ? [[x1, lane], [x2, lane]] : [[x1 + 80, lane], [x2 - 80, lane]];
    const mid = [0.125 * x1 + 0.375 * (c1[0] + c2[0]) + 0.125 * x2, 0.125 * y1 + 0.375 * (c1[1] + c2[1]) + 0.125 * y2];
    return { d: `M${x1} ${y1}C${c1[0]} ${c1[1]} ${c2[0]} ${c2[1]} ${x2} ${y2}`, mid };
  };

  const summary =
    edges.map((e) => `${name(byId.get(e.from)!)} → ${name(byId.get(e.to)!)} ${t.status[e.status]}`).join(", ") ||
    nodes.map((n) => `${name(n)} ${t.status[n.status]}`).join(", ");
  const services = nodes.filter((n) => n.kind === "service");
  const ordered = [...edges].sort((a, b) => Number(edgeKey(a) === sel) - Number(edgeKey(b) === sel));

  return (
    <div className="flex flex-col gap-3 fit:min-h-0 fit:flex-1">
      <ul aria-label={t.legend.label} className="flex flex-wrap gap-x-5 gap-y-1 text-xs text-black/70 dark:text-white/70">
        <li className="flex items-center gap-1.5">
          <svg viewBox="0 0 28 10" className="h-2.5 w-7" aria-hidden>
            <path d="M0 2h28" strokeWidth={1.5} className={STROKE.normal} />
            <path d="M0 7h28" strokeWidth={4} className={STROKE.normal} />
          </svg>
          {t.legend.width}
        </li>
        <li className="flex items-center gap-1.5">
          <svg viewBox="0 0 36 6" className="h-1.5 w-9" aria-hidden>
            {(["normal", "warning", "critical"] as const).map((s, i) => (
              <path key={s} d={`M${i * 12} 3h10`} strokeWidth={3} className={STROKE[s]} />
            ))}
          </svg>
          {t.legend.color}
        </li>
        <li className="flex items-center gap-1.5">
          <span className="size-2.5 rounded-sm border border-black/20 dark:border-white/30" aria-hidden />
          {t.legend.instances}
        </li>
      </ul>

      {/* A tall graph scrolls inside its box so the tables below keep their share of the column. */}
      <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10 fit:max-h-[60%] fit:shrink-0 fit:overflow-auto">
        <svg
          viewBox={`0 0 ${width} ${H}`}
          role="img"
          aria-label={t.map.replace("{edges}", summary)}
          className="mx-auto block w-full text-foreground"
          style={{ minWidth: width, maxWidth: width * 1.3 }}
        >
          <defs>
            {(["normal", "warning", "critical"] as const).map((s) => (
              <marker key={s} id={`${id}-${s}`} viewBox="0 0 10 10" refX={10} refY={5} markerWidth={9} markerHeight={9} markerUnits="userSpaceOnUse" orient="auto">
                <path d="M0 0L10 5L0 10z" className={FILL[s]} />
              </marker>
            ))}
          </defs>

          {ordered.map((e) => {
            const { d } = geometry(e);
            const on = edgeKey(e) === sel;
            const w = lineW(e);
            return (
              <g key={edgeKey(e)} className="cursor-pointer" onClick={() => setPicked(edgeKey(e))}>
                {on && <path d={d} fill="none" strokeWidth={w + 8} className="stroke-blue-500/25 dark:stroke-blue-400/60" />}
                <path d={d} fill="none" strokeWidth={w} className={STROKE[e.status]} markerEnd={`url(#${id}-${e.status})`} />
                {/* Wide invisible hit area: thin lines are hard to click. */}
                <path d={d} fill="none" strokeWidth={16} stroke="transparent" pointerEvents="stroke" />
              </g>
            );
          })}

          {nodes.map((n) => {
            const { x, y } = at(n.id);
            const on = n.id === sel;
            const select = n.kind === "service" ? () => setPicked(n.id) : undefined;
            const label = name(n);
            return (
              <g key={n.id} onClick={select} className={select ? "cursor-pointer" : undefined}>
                {n.kind === "db" ? (
                  <path
                    d={`M${x} ${y + 7}a${NODE_W / 2} 7 0 0 1 ${NODE_W} 0v${BOX_H - 14}a${NODE_W / 2} 7 0 0 1 ${-NODE_W} 0zM${x} ${y + 7}a${NODE_W / 2} 7 0 0 0 ${NODE_W} 0`}
                    strokeWidth={1.5}
                    className={BOX[n.status]}
                  />
                ) : (
                  <rect
                    x={x} y={y} width={NODE_W} height={BOX_H}
                    rx={n.kind === "external" ? BOX_H / 2 : 8}
                    strokeWidth={on ? 3 : 1.5}
                    strokeDasharray={n.kind === "external" ? "5 4" : undefined}
                    className={`${BOX[n.status]} ${on ? "stroke-blue-500 dark:stroke-blue-400" : ""}`}
                  />
                )}
                <text x={x + NODE_W / 2} y={y + (n.kind === "db" ? 26 : 22)} textAnchor="middle" fontSize={13} className="fill-current font-semibold">
                  <title>{label}</title>
                  {label.length > 21 ? `${label.slice(0, 20)}…` : label}
                </text>
                <text x={x + NODE_W / 2} y={y + (n.kind === "db" ? 42 : 40)} textAnchor="middle" fontSize={12} className="tabular-nums">
                  {n.kind !== "external" && <tspan className={`font-medium ${TEXT[n.status]}`}>{`${t.status[n.status]} · `}</tspan>}
                  <tspan className="fill-current opacity-70">{`${tps(n.tps)} ${t.tps}`}</tspan>
                </text>
                {n.instances.length > 0 && (
                  <>
                    <rect x={x} y={y + BOX_H + 4} width={NODE_W} height={instLines(n) * INST_H + 6} rx={4}
                      className="fill-black/[.02] stroke-black/10 dark:fill-white/5 dark:stroke-white/15" />
                    {n.instances.slice(0, MAX_INST).map((i, k) => (
                      <g key={i.id}>
                        <title>{`${i.id}: ${t.status[i.status]}`}</title>
                        <circle cx={x + 12} cy={y + BOX_H + 16 + k * INST_H} r={4} className={DOT[i.status]} />
                        <text x={x + 22} y={y + BOX_H + 20 + k * INST_H} fontSize={11} className="fill-current">
                          {i.id.length > 12 ? `${i.id.slice(0, 11)}…` : i.id}
                        </text>
                        <text x={x + NODE_W - 8} y={y + BOX_H + 20 + k * INST_H} fontSize={11} textAnchor="end" className={`font-medium ${TEXT[i.status]}`}>
                          {t.status[i.status]}
                        </text>
                      </g>
                    ))}
                    {n.instances.length > MAX_INST && (
                      <text x={x + 22} y={y + BOX_H + 20 + MAX_INST * INST_H} fontSize={11} className="fill-current opacity-60">
                        {`+${n.instances.length - MAX_INST}`}
                      </text>
                    )}
                  </>
                )}
              </g>
            );
          })}

          {/* Labels last: wider than the column gap in some locales, so they must not hide under the node boxes. */}
          {ordered.map((e) => {
            const { mid } = geometry(e);
            const w = lineW(e);
            return (
              <g key={edgeKey(e)} className="cursor-pointer" onClick={() => setPicked(edgeKey(e))}>
                <text x={mid[0]} y={mid[1] - w / 2 - 6} textAnchor="middle" fontSize={12} className={`font-medium tabular-nums ${TEXT[e.status]}`} style={HALO}>
                  {`${tps(e.tps)} ${t.tps}${e.err > 0 ? ` · ${pct(e.err)}` : ""}`}
                </text>
                <text x={mid[0]} y={mid[1] + w / 2 + 15} textAnchor="middle" fontSize={11} className={`tabular-nums ${TEXT[e.status]}`} style={HALO}>
                  {`${t.p95} ${ms(e.p95)}${e.status !== "normal" ? ` · ${t.status[e.status]}` : ""}`}
                </text>
              </g>
            );
          })}
        </svg>
      </div>

      <Details sel={sel} byId={byId} edges={edges} name={name} locale={locale} t={t} fmt={{ tps, ms, pct }} />

      <FitPanel className="flex flex-col gap-3 fit:min-h-24 fit:flex-1">
        {edges.length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <caption className="mb-1 text-left text-sm font-semibold">{t.edges}</caption>
              <thead className="text-xs text-black/60 dark:text-white/60">
                <tr className="border-b border-black/10 dark:border-white/10">
                  <th className="px-2 py-1 text-left font-medium">{t.link}</th>
                  <th className="px-2 py-1 text-left font-medium">{t.state}</th>
                  <th className="px-2 py-1 text-right font-medium">{t.tps}</th>
                  <th className="px-2 py-1 text-right font-medium">{t.errorRate}</th>
                  <th className="px-2 py-1 text-right font-medium">{t.p95}</th>
                </tr>
              </thead>
              <tbody>
                {edges.map((e) => {
                  const on = edgeKey(e) === sel;
                  return (
                    <tr key={edgeKey(e)} className={`border-b border-black/5 dark:border-white/5 ${on ? "bg-blue-500/10" : ""}`}>
                      <td className="px-2 py-1">
                        <button type="button" aria-pressed={on} onClick={() => setPicked(edgeKey(e))} className="text-left hover:underline">
                          {`${name(byId.get(e.from)!)} → ${name(byId.get(e.to)!)}`}
                        </button>
                      </td>
                      <td className="px-2 py-1">
                        <StatusBadge status={e.status} t={t} />
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">{tps(e.tps)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{pct(e.err)}</td>
                      <td className="px-2 py-1 text-right tabular-nums">{ms(e.p95)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <caption className="mb-1 text-left text-sm font-semibold">{t.services}</caption>
            <thead className="text-xs text-black/60 dark:text-white/60">
              <tr className="border-b border-black/10 dark:border-white/10">
                <th className="px-2 py-1 text-left font-medium">{t.service}</th>
                <th className="px-2 py-1 text-left font-medium">{t.state}</th>
                <th className="px-2 py-1 text-left font-medium">{t.instances}</th>
              </tr>
            </thead>
            <tbody>
              {services.map((n) => {
                const on = n.id === sel;
                return (
                  <tr key={n.id} className={`border-b border-black/5 dark:border-white/5 ${on ? "bg-blue-500/10" : ""}`}>
                    <td className="px-2 py-1">
                      <button type="button" aria-pressed={on} onClick={() => setPicked(n.id)} className="text-left hover:underline">
                        {n.name}
                      </button>
                    </td>
                    <td className="px-2 py-1">
                      <StatusBadge status={n.status} t={t} />
                    </td>
                    <td className="px-2 py-1 text-xs">{n.instances.map((i) => `${i.id} ${t.status[i.status]}`).join(", ")}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </FitPanel>
    </div>
  );
}

const BADGE: Record<Status, string> = {
  normal: "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300",
  warning: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  critical: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
};

function StatusBadge({ status, t }: { status: Status; t: T }) {
  return <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${BADGE[status]}`}>{t.status[status]}</span>;
}

type Fmt = { tps: (v: number) => string; ms: (v: number) => string; pct: (v: number) => string };

/** Card under the map for the selected edge (or service node), with links to drill into its callee. */
function Details({ sel, byId, edges, name, locale, t, fmt }: {
  sel: string; byId: Map<string, Node>; edges: Edge[]; name: (n: Node) => string; locale: string; t: T; fmt: Fmt;
}) {
  const edge = edges.find((e) => edgeKey(e) === sel);
  const node = byId.get(sel);
  const stats = edge ?? node;
  if (!stats) return null;
  // A DB has no instances or pages of its own: drill into the service that calls it.
  const svc = edge ? (byId.get(edge.to)!.kind === "db" ? byId.get(edge.from)! : byId.get(edge.to)!) : node!;
  // Only blame an instance when the selection is actually unhealthy (a healthy DB link would otherwise name the caller's bad pod).
  const bad = stats.status === "normal" ? undefined : culprit(svc.instances);
  const title = edge
    ? t.selectedEdge.replace("{from}", name(byId.get(edge.from)!)).replace("{to}", name(byId.get(edge.to)!))
    : t.selectedService.replace("{name}", svc.name);
  const tx = `/${locale}/services/${encodeURIComponent(svc.name)}${bad ? `?instance=${encodeURIComponent(bad.id)}` : ""}`;
  const logs = `/${locale}/logs?${new URLSearchParams({ service: svc.name, ...(bad && { instance: bad.id }), level: "warn" })}`;
  const tiles = [
    { label: t.calls, value: fmt.tps(stats.tps) },
    { label: t.errorRate, value: fmt.pct(stats.err) },
    { label: t.p95Long, value: fmt.ms(stats.p95) },
  ];
  const btn = "rounded-md border border-black/15 px-3 py-1.5 text-sm hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10";

  return (
    <section aria-labelledby="topology-selected" className="rounded-lg border border-black/10 p-3 dark:border-white/10">
      <p aria-live="polite" className="sr-only">{title}</p>
      <div className="mb-2 flex flex-wrap items-center gap-2">
        <h2 id="topology-selected" className="text-sm font-semibold">{title}</h2>
        <StatusBadge status={stats.status} t={t} />
      </div>
      <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        {tiles.map((k) => (
          <div key={k.label} className="rounded-md border border-black/10 px-2.5 py-1.5 dark:border-white/10">
            <dt className="text-[11px] opacity-70">{k.label}</dt>
            <dd className="text-lg font-semibold tabular-nums">{k.value}</dd>
          </div>
        ))}
        <div className="col-span-2 rounded-md border border-black/10 px-2.5 py-1.5 sm:col-span-1 dark:border-white/10">
          <dt className="text-[11px] opacity-70">{t.culprit}</dt>
          {bad ? (
            <dd>
              <span className={`block truncate font-semibold ${bad.status === "critical" ? "text-red-600 dark:text-red-400" : "text-amber-700 dark:text-amber-400"}`} title={bad.id}>
                {bad.id} · {t.status[bad.status]}
              </span>
              <span className="text-xs tabular-nums opacity-70">{`${t.errorRate} ${fmt.pct(bad.err)} · ${t.p95} ${fmt.ms(bad.p95)}`}</span>
            </dd>
          ) : (
            <dd className="text-lg font-semibold opacity-60">{t.none}</dd>
          )}
        </div>
      </dl>
      <div className="mt-3 flex flex-wrap gap-2">
        <Link href={tx} className={btn}>{edge ? t.edgeTransactions : t.serviceTransactions}</Link>
        <Link href={logs} className={btn}>
          {bad ? t.instanceLogs.replace("{instance}", bad.id) : t.serviceLogs.replace("{service}", svc.name)}
        </Link>
      </div>
    </section>
  );
}
