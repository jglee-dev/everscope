import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUCKETS, RANGES, denseBuckets, errorSearch, isGroupId, normalizeMessage, normalizeSql, occurrencesSql, parseErrorParams, relativeTime, sparkPoints,
} from "./errors.ts";

test("normalizeMessage: numbers, UUIDs, long hex and quoted strings become placeholders", () => {
  assert.equal(normalizeMessage("order 42 not found"), "order <n> not found");
  assert.equal(normalizeMessage("user 'bob' and \"alice\""), "user <str> and <str>");
  assert.equal(normalizeMessage("id 3f2b8c1e-1a2b-4c3d-8e9f-0123456789ab gone"), "id <uuid> gone");
  assert.equal(normalizeMessage("at 0xdeadBEEF hash 0123456789abcdef0123"), "at <hex> hash <hex>");
  // Same message shape, different values -> same group.
  assert.equal(normalizeMessage("timeout after 3000ms on 10.0.0.5:8080"), normalizeMessage("timeout after 120ms on 10.0.0.7:9090"));
  assert.equal(normalizeMessage("random failure"), "random failure");
});

test("normalizeSql mirrors NORMALIZE as nested replaceRegexpAll with escaped literals", () => {
  const sql = normalizeSql("message");
  assert.equal(sql.match(/replaceRegexpAll\(/g)?.length, 4);
  assert.ok(sql.includes("'\"[^\"]*\"|\\'[^\\']*\\''"), sql);
  assert.ok(sql.includes("'\\\\d+', '<n>'"), sql);
});

test("occurrencesSql: both sources, bound params only, scope appended to each", () => {
  const sql = occurrencesSql(" AND ServiceName = {service:String}");
  assert.equal(sql.match(/AND ServiceName = \{service:String\}/g)?.length, 2);
  assert.match(sql, /ev_name = 'exception'/);
  assert.match(sql, /StatusCode = 'Error' AND NOT has\(Events.Name, 'exception'\)/);
  assert.match(sql, /lower\(hex\(cityHash64\(fpKey\)\)\) AS fp/);
});

test("parseErrorParams: defaults, unknown values, instance needs a service", () => {
  assert.deepEqual(parseErrorParams({}), { service: undefined, instances: [], range: "1h", q: undefined, sort: "count" });
  const p = parseErrorParams(new URLSearchParams("range=6h&service=a&instance=x&instance=y&q=+boom+&sort=recent"));
  assert.deepEqual(p, { service: "a", instances: ["x", "y"], range: "6h", q: "boom", sort: "recent" });
  assert.equal(parseErrorParams({ range: "7d", sort: "x", instance: "x" }).range, "1h");
  assert.deepEqual(parseErrorParams({ instance: "x" }).instances, []);
});

test("errorSearch round-trips and drops defaults", () => {
  const p = parseErrorParams(new URLSearchParams("range=6h&service=a&instance=x&q=boom&sort=recent"));
  assert.deepEqual(parseErrorParams(new URLSearchParams(errorSearch(p).slice(1))), p);
  assert.equal(errorSearch(parseErrorParams({})), "");
  assert.equal(errorSearch(p, { service: undefined, q: undefined, sort: "count" }), "?range=6h");
});

test("RANGES: BUCKETS buckets each", () => {
  for (const { seconds, step } of Object.values(RANGES)) assert.equal(seconds / step, BUCKETS);
});

test("denseBuckets / sparkPoints", () => {
  const d = denseBuckets([0, 29, 40], [2, 5, 9]);
  assert.equal(d.length, BUCKETS);
  assert.equal(d[0], 2);
  assert.equal(d[29], 5);
  assert.equal(sparkPoints([0, 1], 10, 10), "0,9.5 10,0.5");
});

test("relativeTime and isGroupId", () => {
  assert.equal(relativeTime(180, "ko"), "3분 전");
  assert.equal(relativeTime(7200, "en"), "2 hours ago");
  assert.ok(isGroupId("b6809a66b16f2373"));
  assert.ok(!isGroupId("B6809A66"));
  assert.ok(!isGroupId("x' OR 1"));
});
