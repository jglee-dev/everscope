import { test } from "node:test";
import assert from "node:assert/strict";
import { buildGraph, culprit, layout, parseRange, type Box } from "./graph.ts";

const W = 100; // node width used for overlap checks

function noOverlap(boxes: Box[], pos: ReturnType<typeof layout>["pos"]) {
  for (const a of boxes)
    for (const b of boxes) {
      if (a.id >= b.id) continue;
      const p = pos.get(a.id)!, q = pos.get(b.id)!;
      const apart = p.x + W <= q.x || q.x + W <= p.x || p.y + a.h <= q.y || q.y + b.h <= p.y;
      assert.ok(apart, `${a.id} overlaps ${b.id}`);
    }
}

test("parseRange falls back to 5m", () => {
  assert.equal(parseRange("1h"), "1h");
  assert.equal(parseRange("2d"), "5m");
  assert.equal(parseRange(["1h"]), "5m");
});

test("buildGraph: external, service and db edges; self-calls dropped; statuses", () => {
  const rows = [
    { source: "", target: "node", total: 0, n: 600, e: 0, p95: 100 },
    { source: "node", target: "kotlin", total: 0, n: 600, e: 36, p95: 900 },
    { source: "kotlin", target: "kotlin", total: 0, n: 30, e: 0, p95: 5 },
    { source: "", target: "node", total: 1, n: 600, e: 0, p95: 100 },
    { source: "", target: "kotlin", total: 1, n: 630, e: 36, p95: 900 },
  ];
  const db = [{ source: "kotlin", system: "h2", db: "", n: 300, e: 0, p95: 1 }];
  const insts = [
    { service: "kotlin", id: "k1", n: 300, e: 0, p95: 50, ago: 1 },
    { service: "kotlin", id: "k2", n: 300, e: 36, p95: 1200, ago: 1 },
  ];
  const g = buildGraph(rows, db, insts, 300);
  assert.deepEqual(g.nodes.map((n) => n.id), ["ext", "svc:kotlin", "svc:node", "db:h2/@kotlin"]);
  assert.deepEqual(g.edges.map((e) => `${e.from}>${e.to}:${e.status}`), ["svc:node>svc:kotlin:critical", "ext>svc:node:normal", "svc:kotlin>db:h2/@kotlin:normal"]);
  assert.equal(g.edges[0].tps, 2);
  const kotlin = g.nodes[1];
  // 36/630 = 5.7% -> critical on its own; instances sorted worst first, culprit is k2
  assert.equal(kotlin.status, "critical");
  assert.equal(culprit(kotlin.instances)?.id, "k2");
  assert.equal(g.nodes[3].name, "H2 DB");
  assert.equal(g.nodes[0].tps, 2);
  // every node gets its own instance list
  assert.equal(g.nodes[2].instances.length, 0);
});

test("buildGraph: a service's own thresholds grade its node, instances and incoming edges", () => {
  const rows = [
    { source: "a", target: "slow", total: 0, n: 100, e: 0, p95: 2500 },
    { source: "", target: "slow", total: 1, n: 100, e: 0, p95: 2500 },
  ];
  const insts = [{ service: "slow", id: "s1", n: 100, e: 0, p95: 2500, ago: 1 }];
  const g = buildGraph(rows, [], insts, 300, [], new Map([["slow", { errorPct: 5, p95: 5000 }]]));
  const slow = g.nodes.find((n) => n.id === "svc:slow")!;
  assert.equal(slow.status, "warning");
  assert.equal(slow.instances[0].status, "warning");
  assert.equal(g.edges[0].status, "warning");
  assert.equal(buildGraph(rows, [], insts, 300).edges[0].status, "critical");
});

test("culprit ignores healthy and stale instances", () => {
  assert.equal(culprit([{ id: "a", status: "normal", err: 0, p95: 1 }]), undefined);
  assert.equal(culprit([{ id: "a", status: "noData", err: 0, p95: 1 }]), undefined);
});

test("layout: single service", () => {
  const { pos, ranks } = layout([{ id: "a", h: 50 }], [], 300, 20);
  assert.equal(ranks, 1);
  assert.deepEqual(pos.get("a"), { x: 0, y: 0, rank: 0 });
});

test("layout: chain ranks by longest path, db in the last rank", () => {
  const boxes = [{ id: "ext", h: 40 }, { id: "a", h: 60 }, { id: "b", h: 60 }, { id: "db1", h: 50, last: true }, { id: "db2", h: 50, last: true }];
  const links = [
    { from: "ext", to: "a" }, { from: "a", to: "b" }, { from: "ext", to: "b" }, // shortcut edge must not pull b left
    { from: "a", to: "db1" }, { from: "b", to: "db2" },
  ];
  const { pos, ranks } = layout(boxes, links, 300, 20);
  assert.deepEqual(["ext", "a", "b", "db1", "db2"].map((id) => pos.get(id)!.rank), [0, 1, 2, 3, 3]);
  assert.equal(ranks, 4);
  noOverlap(boxes, pos);
});

test("layout: cycles are broken without hanging or overlap, and are deterministic", () => {
  const boxes = ["ext", "a", "b", "c"].map((id) => ({ id, h: 40 }));
  const links = [{ from: "ext", to: "a" }, { from: "a", to: "b" }, { from: "b", to: "c" }, { from: "c", to: "a" }, { from: "a", to: "a" }];
  const r1 = layout(boxes, links, 300, 20);
  assert.deepEqual(["ext", "a", "b", "c"].map((id) => r1.pos.get(id)!.rank), [0, 1, 2, 3]);
  assert.deepEqual([...layout(boxes, links, 300, 20).pos], [...r1.pos]);
  // a pure cycle (no root) still lays out
  const pure = layout(boxes.slice(1), [{ from: "a", to: "b" }, { from: "b", to: "a" }], 300, 20);
  assert.deepEqual([pure.pos.get("a")!.rank, pure.pos.get("b")!.rank], [0, 1]);
});

test("layout: 8 services with fan-out do not overlap", () => {
  const svcs = Array.from({ length: 8 }, (_, i) => `s${i}`);
  const boxes = [{ id: "ext", h: 40 }, ...svcs.map((id, i) => ({ id, h: 56 + 18 * (i % 3) })), { id: "db", h: 50, last: true }];
  const links = [
    { from: "ext", to: "s0" }, { from: "ext", to: "s1" },
    ...svcs.slice(2).map((s, i) => ({ from: i % 2 ? "s1" : "s0", to: s })),
    { from: "s2", to: "s7" }, { from: "s7", to: "s0" }, // cycle back to an entry service
    ...svcs.slice(4).map((s) => ({ from: s, to: "db" })),
  ];
  const { pos, height } = layout(boxes, links, 300, 20);
  noOverlap(boxes, pos);
  assert.equal(pos.get("db")!.rank, Math.max(...svcs.map((s) => pos.get(s)!.rank)) + 1);
  for (const b of boxes) assert.ok(pos.get(b.id)!.y >= 0 && pos.get(b.id)!.y + b.h <= height);
});

test("buildGraph: a rare failing health check does not outrank a busy failing edge", () => {
  const rows = [
    { source: "", target: "k", total: 0, n: 24, e: 1, p95: 30 }, // 4.2%
    { source: "n", target: "k", total: 0, n: 1000, e: 30, p95: 900 }, // 3%
  ];
  assert.equal(buildGraph(rows, [], [], 300).edges[0].from, "svc:n");
});

test("buildGraph: caller-side calls with no callee span count toward the edge", () => {
  const rows = [
    { source: "n", target: "k", total: 0, n: 900, e: 9, p95: 100 },
    { source: "n", target: "k", total: 1, n: 900, e: 9, p95: 100 },
  ];
  const insts = [{ service: "k", id: "k-2", n: 400, e: 9, p95: 100, ago: 1 }];
  const lost = [
    { source: "n", target: "k-2", n: 100, e: 100, p95: 5 }, // instance host -> its service
    { source: "n", target: "pay.example", n: 30, e: 30, p95: 5 }, // unknown host -> own node
  ];
  const g = buildGraph(rows, [], insts, 300, lost);
  const nk = g.edges.find((e) => e.to === "svc:k")!;
  assert.equal(nk.err, 10.9); // (9 + 100) / (900 + 100)
  assert.equal(nk.tps, 1000 / 300);
  const pay = g.nodes.find((n) => n.name === "pay.example")!;
  assert.equal(pay.status, "critical");
  assert.equal(g.edges[0].to, pay.id);
});

test("buildGraph: in-memory DBs of different services stay separate", () => {
  const db = [
    { source: "a", system: "h2", db: "", n: 1, e: 0, p95: 1 },
    { source: "b", system: "h2", db: "", n: 1, e: 0, p95: 1 },
    { source: "b", system: "postgresql", db: "orders", n: 1, e: 0, p95: 1 },
    { source: "c", system: "postgresql", db: "orders", n: 1, e: 0, p95: 1 },
  ];
  const ids = buildGraph([], db, [], 300).nodes.filter((n) => n.kind === "db").map((n) => n.id);
  assert.deepEqual(ids.sort(), ["db:h2/@a", "db:h2/@b", "db:postgresql/orders"]);
});
