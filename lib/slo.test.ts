import { test } from "node:test";
import assert from "node:assert/strict";
import { budget, burndown, burnRate, deleteSloSql, parseSloForm, perDay, saveSloSql, sloBurns, sloStatus, sloSummary, statsSql, type Slo } from "./slo.ts";
import { fastBurn } from "./alerts.ts";

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};
const ok = { name: " Checkout ", service: "api", endpoint: "", sli: "availability", target: "99.9", window: "30" };

test("parseSloForm accepts availability and latency SLOs; the threshold counts only for latency", () => {
  assert.deepEqual(parseSloForm(form({ ...ok, threshold: "abc" })), {
    ok: true,
    value: { name: "Checkout", service: "api", endpoint: "", sli: "availability", thresholdMs: 0, target: 99.9, windowDays: 30 },
  });
  const r = parseSloForm(form({ ...ok, id: "0123456789abcdef", endpoint: "GET /x", sli: "latency", threshold: "300", target: "99", window: "7" }));
  assert.deepEqual(r, { ok: true, value: { id: "0123456789abcdef", name: "Checkout", service: "api", endpoint: "GET /x", sli: "latency", thresholdMs: 300, target: 99, windowDays: 7 } });
});

test("parseSloForm rejects malformed or out-of-range input", () => {
  const bad = (o: Record<string, string>) => {
    const r = parseSloForm(form({ ...ok, ...o }));
    return r.ok ? undefined : r.error;
  };
  assert.equal(bad({ id: "x' OR 1" }), "id");
  assert.equal(bad({ name: "" }), "name");
  assert.equal(bad({ name: "x".repeat(101) }), "name");
  assert.equal(bad({ service: " " }), "service");
  assert.equal(bad({ endpoint: "x".repeat(301) }), "endpoint");
  assert.equal(bad({ sli: "errors" }), "sli");
  assert.equal(bad({ sli: "latency" }), "threshold");
  assert.equal(bad({ sli: "latency", threshold: "0" }), "threshold");
  assert.equal(bad({ target: "49.9" }), "target");
  assert.equal(bad({ target: "100" }), "target");
  assert.equal(bad({ target: "" }), "target");
  assert.equal(bad({ window: "28" }), "window");
});

test("save and delete bind every value as a parameter", () => {
  const { sql, params } = saveSloSql({ name: "n'); DROP", service: "api", endpoint: "", sli: "availability", thresholdMs: 0, target: 99.9, windowDays: 7 }, "0123456789abcdef", "admin");
  assert.ok(!sql.includes("DROP"));
  assert.equal(params.name, "n'); DROP");
  assert.equal(deleteSloSql("0123456789abcdef", "admin").params.id, "0123456789abcdef");
  const s = statsSql(3600, { service: "api" });
  assert.deepEqual(s.params, { seconds: 3600, service: "api" });
  assert.ok(s.sql.includes("service = {service:String}"));
});

test("budget: allowed bad events, what is left, and the good ratio", () => {
  const b = budget(100_000, 25, 99.9); // 100 allowed
  assert.equal(Math.round(b.allowed), 100);
  assert.equal(Math.round(b.left), 75);
  assert.ok(Math.abs(b.remaining - 0.75) < 1e-9);
  assert.equal(b.sli, 0.99975);
  assert.ok(budget(1000, 2, 99.9).remaining < 0, "overspent goes negative");
  assert.deepEqual(budget(0, 0, 99.9), { sli: null, allowed: 0, left: 0, remaining: 1 });
});

test("burnRate: 1 = on pace to use exactly the budget", () => {
  assert.ok(Math.abs(burnRate(1000, 1, 99.9) - 1) < 1e-9);
  assert.ok(Math.abs(burnRate(1000, 144, 99) - 14.4) < 1e-9);
  assert.equal(burnRate(0, 0, 99.9), 0);
  assert.equal(fastBurn(14.4, 14.4), true);
  assert.equal(fastBurn(20, 14.3), false, "the short window must agree");
  assert.equal(fastBurn(14.3, 30), false);
});

test("sloStatus: exhausted, at risk (little left or fast 6h burn), ok", () => {
  assert.equal(sloStatus(0, 0), "exhausted");
  assert.equal(sloStatus(-0.5, 0), "exhausted");
  assert.equal(sloStatus(0.2, 0), "risk");
  assert.equal(sloStatus(0.9, 6), "risk");
  assert.equal(sloStatus(0.9, 5.9), "ok");
});

test("burndown and perDay", () => {
  // 1000 events, target 99 -> 10 allowed.
  assert.deepEqual(burndown([{ n: 500, b: 0 }, { n: 300, b: 5 }, { n: 200, b: 10 }], 99).map((v) => Math.round(v * 100) / 100), [1, 0.5, -0.5]);
  assert.deepEqual(burndown([{ n: 0, b: 0 }], 99), [1]);
  const days = perDay([{ t: 0, n: 1, b: 0 }, { t: 14400, n: 2, b: 1 }, { t: 86400, n: 5, b: 0 }]);
  assert.deepEqual(days, [{ day: 0, n: 3, b: 1 }, { day: 86400, n: 5, b: 0 }]);
});

test("sloBurns: per SLO burn rates; SLOs without traffic get zeros", () => {
  const slo = (id: string): Slo => ({ id, name: id, service: "api", endpoint: "", sli: "availability", thresholdMs: 0, target: 99, windowDays: 30, endpointId: "", updated: 0, updatedBy: "" });
  const stats = [{ id: "a", n: 0, b: 0, n6h: 0, b6h: 0, n1h: 1000, b1h: 200, n5m: 100, b5m: 20, c5m: 100 }];
  const [a, b] = sloBurns([slo("a"), slo("b")], stats);
  assert.ok(Math.abs(a.burn1h - 20) < 1e-9 && Math.abs(a.burn5m - 20) < 1e-9);
  assert.equal(a.calls5m, 100);
  assert.deepEqual([b.burn1h, b.burn5m, b.calls5m], [0, 0, 0]);
});

test("sloSummary: budget, burn rates and status from one SLO's stats", () => {
  const x = { id: "a", n: 100_000, b: 90, n6h: 1000, b6h: 6, n1h: 100, b1h: 0, n5m: 10, b5m: 0, c5m: 10 };
  const s = sloSummary({ target: 99.9 }, x);
  assert.ok(Math.abs(s.budget.remaining - 0.1) < 1e-9);
  assert.ok(Math.abs(s.burn6h - 6) < 1e-9);
  assert.equal(s.status, "risk");
  assert.equal(sloSummary({ target: 99.9 }).status, "ok", "no traffic");
});

test("latency targets stop at 99.5%, so one bad minute in an hour does not page", () => {
  const lat = { name: "n", service: "api", sli: "latency", threshold: "300", target: "99.9", window: "30" };
  assert.deepEqual(parseSloForm(form(lat)), { ok: false, error: "target" });
  assert.equal(parseSloForm(form({ ...lat, target: "99.5" })).ok, true);
  assert.equal(fastBurn(burnRate(60, 1, 99.5), burnRate(5, 1, 99.5)), false);
  assert.equal(fastBurn(burnRate(60, 5, 99.5), burnRate(5, 1, 99.5)), true, "five bad minutes do");
});
