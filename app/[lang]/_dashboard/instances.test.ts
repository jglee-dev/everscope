import { test } from "node:test";
import assert from "node:assert/strict";
import { cardStatus, instanceStatus, limitsFor, status } from "./instances.ts";

const row = { service: "s", id: "i", n: 100, e: 0, p95: 100, ago: 5 };

test("instanceStatus grades live instances and marks stale ones noData", () => {
  assert.equal(instanceStatus(row), "normal");
  assert.equal(instanceStatus({ ...row, e: 6 }), "critical");
  assert.equal(instanceStatus({ ...row, p95: 1500 }), "warning");
  assert.equal(instanceStatus({ ...row, e: 50, ago: 61 }), "noData");
});

test("status uses a service's own critical thresholds, defaulting to CRITICAL", () => {
  const rules = new Map([["slow", { errorPct: 5, p95: 5000 }]]);
  assert.equal(status(0, 2500), "critical");
  assert.equal(status(0, 2500, limitsFor(rules, "slow")), "warning");
  assert.equal(status(0, 2000, limitsFor(rules, "slow")), "normal");
  assert.equal(status(0, 1000), "warning");
  assert.equal(status(0, 5000, limitsFor(rules, "slow")), "critical");
  assert.equal(status(0, 2500, limitsFor(rules, "other")), "critical");
  assert.equal(instanceStatus({ ...row, p95: 2500 }, limitsFor(rules, "slow")), "warning");
  assert.equal(status(0.5, 0, { errorPct: 0.5, p95: 2000 }), "critical");
});

test("cardStatus raises to the worst live instance only", () => {
  assert.deepEqual(cardStatus("normal", [{ id: "a", status: "normal" }, { id: "b", status: "critical" }]), { status: "critical", culprit: "b" });
  assert.deepEqual(cardStatus("critical", [{ id: "b", status: "critical" }]), { status: "critical", culprit: undefined });
  assert.deepEqual(cardStatus("normal", [{ id: "old", status: "noData" }]), { status: "normal", culprit: undefined });
  assert.deepEqual(cardStatus("warning", []), { status: "warning", culprit: undefined });
});
