import { test } from "node:test";
import assert from "node:assert/strict";
import { buildWhere, paginate, parseFilters, toSearch } from "./logs.ts";

test("parseFilters validates and defaults", () => {
  assert.deepEqual(parseFilters(new URLSearchParams("")), {
    service: undefined, instances: [], level: undefined, q: undefined, traceId: undefined, range: "1h", before: undefined,
  });
  const f = parseFilters({
    service: " kotlin-api ", level: "warn", q: "failed", traceId: "ABCDEF0123456789ABCDEF0123456789", range: "6h", before: "1700000000000",
  });
  assert.deepEqual(f, {
    service: "kotlin-api", instances: [], level: "warn", q: "failed", traceId: "abcdef0123456789abcdef0123456789", range: "6h", before: 1700000000000,
  });
  const bad = parseFilters({ level: "loud", traceId: "xyz", range: "7d", before: "-1", q: ["a", "b"] });
  assert.equal(bad.level, undefined);
  assert.equal(bad.traceId, undefined);
  assert.equal(bad.range, "1h");
  assert.equal(bad.before, undefined);
  assert.equal(bad.q, "a");
});

test("toSearch round-trips and overrides", () => {
  const f = parseFilters(new URLSearchParams("service=a b&level=error&range=15m"));
  assert.deepEqual(parseFilters(new URLSearchParams(toSearch(f))), f);
  assert.equal(toSearch(f, { before: 5 }), "service=a+b&level=error&range=15m&before=5");
});

test("buildWhere binds every user value", () => {
  const evil = "x' OR 1=1 --";
  const { where, params } = buildWhere(parseFilters({ service: evil, q: evil, level: "error", before: "10" }));
  assert.ok(!where.includes(evil));
  assert.equal(params.service, evil);
  assert.equal(params.q, evil);
  assert.deepEqual(params.tokens, ["x", "or", "1", "1"]);
  assert.equal(params.minSeverity, 17);
  assert.match(where, /fromUnixTimestamp64Milli\(\{before:Int64\}\)/);
  assert.doesNotMatch(buildWhere(parseFilters({ before: "10" }), { paging: false }).where, /before/);
});

test("buildWhere text search: word uses the index, phrases and non-ASCII add a substring check", () => {
  const word = buildWhere(parseFilters({ q: "Failed" }));
  assert.deepEqual(word.params.tokens, ["failed"]);
  assert.equal(word.params.q, undefined);
  const korean = buildWhere(parseFilters({ q: "주문" }));
  assert.equal(korean.params.tokens, undefined);
  assert.equal(korean.params.q, "주문");
});

test("paginate keeps equal timestamps on one page", () => {
  const rows = (...ms: number[]) => ms.map((m) => ({ ms: m }));
  assert.deepEqual(paginate(rows(5, 4), 2), { rows: rows(5, 4) });
  assert.deepEqual(paginate(rows(5, 4, 3), 2), { rows: rows(5, 4), next: 4 });
  assert.deepEqual(paginate(rows(5, 4, 4), 2), { rows: rows(5), next: 5 });
  assert.deepEqual(paginate(rows(4, 4, 4), 2), { rows: rows(4, 4), next: 4 });
});

test("instance group needs a service and is bound", () => {
  assert.deepEqual(parseFilters({ instance: "kotlin-api-1" }).instances, []);
  const f = parseFilters(new URLSearchParams("service=kotlin-api&instance=kotlin-api-1&instance=kotlin-api-2&instance=kotlin-api-1&range=15m"));
  assert.deepEqual(f.instances, ["kotlin-api-1", "kotlin-api-2"]);
  assert.equal(toSearch(f), "service=kotlin-api&instance=kotlin-api-1&instance=kotlin-api-2&range=15m");
  assert.deepEqual(parseFilters({ service: "a", instance: ["x", "y"] }).instances, ["x", "y"]);
  const evil = "x' OR 1=1 --";
  const { where, params } = buildWhere(parseFilters({ service: "a", instance: evil }));
  assert.ok(!where.includes(evil));
  assert.deepEqual(params.instances, [evil]);
  assert.match(where, /ResourceAttributes\['service\.instance\.id'\] IN \{instances:Array\(String\)\}/);
  assert.equal(buildWhere({ range: "1h", instances: ["i"] }).params.instances, undefined);
});
