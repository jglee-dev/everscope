import { test } from "node:test";
import assert from "node:assert/strict";
import {
  BUCKETS, RANGES, STATUS_FILTER_SQL, bucketSql, denseBuckets, errorSearch, errorState, errorStep, isGroupId, normalizeMessage, normalizeSql, occurrencesSql, parseErrorParams, relativeTime, sparkPoints, stateSql,
} from "./errors.ts";

const NOW = 1_796_000_000;
const rel = (seconds: number) => ({ from: NOW - seconds, to: NOW, seconds, absolute: false, ignored: false, now: NOW });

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
  assert.deepEqual(parseErrorParams({}, NOW), { service: undefined, instances: [], range: "1h", q: undefined, sort: "count", status: "active", w: rel(3600) });
  const p = parseErrorParams(new URLSearchParams("range=6h&service=a&instance=x&instance=y&q=+boom+&sort=recent&status=ignored"), NOW);
  assert.deepEqual(p, { service: "a", instances: ["x", "y"], range: "6h", q: "boom", sort: "recent", status: "ignored", w: rel(21600) });
  assert.equal(parseErrorParams({ status: "open" }, NOW).status, "active");
  assert.equal(parseErrorParams({ range: "7d", sort: "x", instance: "x" }, NOW).range, "1h");
  assert.deepEqual(parseErrorParams({ instance: "x" }, NOW).instances, []);
});

test("errorSearch round-trips and drops defaults", () => {
  const p = parseErrorParams(new URLSearchParams("range=6h&service=a&instance=x&q=boom&sort=recent&status=all"), NOW);
  assert.deepEqual(parseErrorParams(new URLSearchParams(errorSearch(p).slice(1)), NOW), p);
  assert.equal(errorSearch(parseErrorParams({}, NOW)), "");
  assert.equal(errorSearch(p, { service: undefined, q: undefined, sort: "count" }), "?range=6h&status=all");
  assert.equal(errorSearch(p, { service: undefined, q: undefined, sort: "count", status: "active" }), "?range=6h");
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

test("absolute window: kept in links, BUCKETS buckets cover it, bucketed from {to}", () => {
  const p = parseErrorParams({ from: String(NOW - 5000), to: String(NOW - 1000) }, NOW);
  assert.equal(p.w.absolute, true);
  assert.equal(errorSearch(p), `?from=${NOW - 5000}&to=${NOW - 1000}`);
  assert.ok(errorStep(p) * BUCKETS >= p.w.seconds);
  assert.match(bucketSql(p.w), /\{to:UInt32\}/);
});

test("errorState: no row = open, regressed = resolved and seen again after resolvedAt; stateSql mirrors it", () => {
  assert.equal(errorState("", 0, 100), "open");
  assert.equal(errorState("open", 0, 100), "open");
  assert.equal(errorState("ignored", 0, 100), "ignored");
  assert.equal(errorState("resolved", 100, 100), "resolved");
  assert.equal(errorState("resolved", 100, 50), "resolved");
  assert.equal(errorState("resolved", 100, 101), "regressed");
  assert.equal(stateSql("s", "r", "l"), "multiIf(s = 'ignored', 'ignored', s = 'resolved', if(l > r, 'regressed', 'resolved'), 'open')");
  assert.equal(STATUS_FILTER_SQL.active, "state IN ('open', 'regressed')");
});
