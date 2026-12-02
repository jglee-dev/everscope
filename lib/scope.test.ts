import { test } from "node:test";
import assert from "node:assert/strict";
import { parseScope, scopeWhere, setInstances, MAX_INSTANCES } from "./scope.ts";
import { encodeParam } from "./clickhouse.ts";

test("parseScope reads repeated instances from URLSearchParams and Next searchParams", () => {
  assert.deepEqual(parseScope(new URLSearchParams("service=a&instance=a-1&instance=a-2&instance=a-1")), {
    service: "a",
    instances: ["a-1", "a-2"],
  });
  assert.deepEqual(parseScope({ instance: ["x", " ", "y"], service: " " }), { service: undefined, instances: ["x", "y"] });
  assert.deepEqual(parseScope({ instance: "x" }), { service: undefined, instances: ["x"] });
  assert.deepEqual(parseScope({}), { service: undefined, instances: [] });
  const many = new URLSearchParams(Array.from({ length: 80 }, (_, i) => ["instance", `i${i}`]));
  assert.equal(parseScope(many).instances.length, MAX_INSTANCES);
});

test("scopeWhere binds values, never interpolates", () => {
  const evil = "x' OR 1=1 --";
  const { sql, params } = scopeWhere({ service: evil, instances: [evil, "b"] });
  assert.ok(!sql.includes(evil));
  assert.equal(sql, " AND ServiceName = {service:String} AND ResourceAttributes['service.instance.id'] IN {instances:Array(String)}");
  assert.deepEqual(params, { service: evil, instances: [evil, "b"] });
  assert.deepEqual(scopeWhere({ instances: [] }), { sql: "", params: {} });
});

test("setInstances replaces instance params", () => {
  const q = setInstances(new URLSearchParams("range=1h&instance=old"), ["a", "b"]);
  assert.equal(q.toString(), "range=1h&instance=a&instance=b");
});

test("encodeParam escapes array elements", () => {
  assert.equal(encodeParam(["a", "it's", "back\\slash"]), "['a','it\\'s','back\\\\slash']");
  assert.equal(encodeParam(3), "3");
});
