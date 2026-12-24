import { test } from "node:test";
import assert from "node:assert/strict";
import { alertSearch, episodesSql, firingSql, parseAlertParams } from "./alert-history.ts";

test("parseAlertParams defaults to 7d and all rules, and drops unknown values", () => {
  assert.deepEqual(parseAlertParams({}), { service: undefined, instances: [], range: "7d", rule: undefined });
  assert.deepEqual(parseAlertParams({ range: "1y", rule: "x", instance: "i" }), { service: undefined, instances: [], range: "7d", rule: undefined });
  const p = parseAlertParams({ range: "30d", rule: "instance_down", service: "api", instance: ["a", "b"] });
  assert.equal(alertSearch(p), "?range=30d&rule=instance_down&service=api&instance=a&instance=b");
  assert.equal(alertSearch(p, { range: "7d", rule: undefined, service: undefined }), "");
});

test("history SQL binds the scope and rule; the firing list ignores the rule filter", () => {
  const p = parseAlertParams({ rule: "service_critical", service: "a'b", instance: "i" });
  const e = episodesSql(p);
  assert.ok(!e.sql.includes("a'b"));
  assert.deepEqual(e.params, { service: "a'b", instances: ["i"], rule: "service_critical", seconds: 604800 });
  assert.ok(e.sql.includes("service IN ('', {service:String})"), "system-wide alerts show in every scope");
  assert.deepEqual(firingSql(p).params, { service: "a'b", instances: ["i"] });
});
