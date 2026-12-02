import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScope, scopeWhere } from "./scope.ts";

test("parseScope reads URLSearchParams and Next searchParams objects", () => {
  assert.deepEqual(parseScope(new URLSearchParams("service=a&instance=a-1")), { service: "a", instance: "a-1" });
  assert.deepEqual(parseScope({ instance: ["x", "y"], service: " " }), { service: undefined, instance: "x" });
  assert.deepEqual(parseScope({}), { service: undefined, instance: undefined });
});

test("scopeWhere binds values, never interpolates", () => {
  const evil = "x' OR 1=1 --";
  const { sql, params } = scopeWhere({ service: evil, instance: evil });
  assert.ok(!sql.includes(evil));
  assert.equal(sql, " AND ServiceName = {service:String} AND ResourceAttributes['service.instance.id'] = {instance:String}");
  assert.deepEqual(params, { service: evil, instance: evil });
  assert.deepEqual(scopeWhere({}), { sql: "", params: {} });
});
