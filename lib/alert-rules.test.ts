import { test } from "node:test";
import assert from "node:assert/strict";
import { parseRuleForm, saveRuleSql, toSettings, type RuleRow } from "./alert-rules.ts";
import { DEFAULT_RULES } from "./alerts.ts";

const form = (o: Record<string, string>) => {
  const f = new FormData();
  for (const [k, v] of Object.entries(o)) f.set(k, v);
  return f;
};

test("parseRuleForm: empty thresholds mean the default, unchecked boxes are off", () => {
  assert.deepEqual(parseRuleForm(form({ service: " api ", errorPct: "", p95: "", minSample: "" })), {
    ok: true,
    value: { service: "api", errorPct: null, p95: null, minSample: null, serviceCritical: false, instanceDown: false, errorRegressed: false, anomaly: false, mute: "keep" },
  });
  const r = parseRuleForm(form({ service: "api", errorPct: "2.5", p95: "1500", minSample: "50", serviceCritical: "on", instanceDown: "on", errorRegressed: "on", anomaly: "on", mute: "4h" }));
  assert.deepEqual(r, { ok: true, value: { service: "api", errorPct: 2.5, p95: 1500, minSample: 50, serviceCritical: true, instanceDown: true, errorRegressed: true, anomaly: true, mute: "4h" } });
});

test("parseRuleForm rejects out-of-range or malformed input", () => {
  const bad = (o: Record<string, string>) => {
    const r = parseRuleForm(form({ service: "api", ...o }));
    return r.ok ? undefined : r.error;
  };
  assert.equal(bad({ service: "" }), "service");
  assert.equal(bad({ service: "x".repeat(201) }), "service");
  assert.equal(bad({ errorPct: "101" }), "errorPct");
  assert.equal(bad({ errorPct: "-1" }), "errorPct");
  assert.equal(bad({ errorPct: "abc" }), "errorPct");
  assert.equal(bad({ errorPct: "0" }), "errorPct", "0% would fire on every service and never resolve");
  assert.equal(bad({ p95: "0" }), "p95");
  assert.equal(bad({ p95: "600001" }), "p95");
  assert.equal(bad({ minSample: "1.5" }), "minSample");
  assert.equal(bad({ minSample: "100001" }), "minSample");
  assert.equal(bad({ mute: "1y" }), "mute");
  assert.equal(bad({ errorPct: "0.01", p95: "600000", minSample: "1" }), undefined, "bounds are inclusive");
});

test("saveRuleSql binds every value and only whitelisted mute SQL", () => {
  const { sql, params } = saveRuleSql({ service: "a'b", errorPct: null, p95: 10, minSample: null, serviceCritical: true, instanceDown: false, errorRegressed: true, anomaly: false, mute: "forever" }, "kim");
  assert.ok(!sql.includes("a'b") && !sql.includes("kim"));
  assert.deepEqual(params, { service: "a'b", errorPct: "\\N", p95: 10, minSample: "\\N", serviceCritical: 1, instanceDown: 0, errorRegressed: 1, anomaly: 0, user: "kim" });
});

test("toSettings fills defaults for missing overrides", () => {
  const row: RuleRow = { service: "api", errorPct: null, p95: 900, minSample: null, serviceCritical: true, instanceDown: false, errorRegressed: false, anomaly: false, mutedUntil: 5, muted: false, updated: 0, updatedBy: "kim" };
  assert.deepEqual(toSettings([row]).get("api"), { ...DEFAULT_RULES, p95: 900, instanceDown: false, errorRegressed: false, anomaly: false, mutedUntil: 5 });
});
