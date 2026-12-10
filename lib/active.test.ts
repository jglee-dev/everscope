import { test } from "node:test";
import assert from "node:assert/strict";
import { activeSql, bucketIndex, byInstance, levelOf, requests, type ActiveRow } from "./active.ts";
import { scopeWhere } from "./scope.ts";
import { ENDPOINT_ID_SQL } from "./endpoints.ts";

const row = (o: Partial<ActiveRow>): ActiveRow => ({
  service: "kotlin-api", instance: "k-1", at: 10_000, nowMs: 12_500, total: 0,
  name: "GET /reports", endpoint: "ab", trace: "t", span: "s", elapsed: 0, thread: "http-nio-1", state: "TIMED_WAITING", stack: "", ...o,
});

test("buckets and levels: 0-1 s, 1-3 s normal, 3-8 s warning, 8 s+ critical", () => {
  assert.deepEqual([0, 999, 1000, 2999, 3000, 7999, 8000, 60_000].map(bucketIndex), [0, 0, 1, 1, 2, 2, 3, 3]);
  assert.deepEqual([500, 2000, 5000, 9000].map(levelOf), ["normal", "normal", "warning", "critical"]);
});

test("byInstance counts reported requests per bucket, keeps total and treats idle markers as zero", () => {
  const rows = [
    row({ elapsed: 9000, total: 5 }),
    row({ elapsed: 4000, total: 5 }),
    row({ elapsed: 200, total: 5 }),
    row({ instance: "k-2", trace: "", name: "", total: 0, at: 11_000 }),
    row({ service: "a-svc", instance: "a-1", elapsed: 1500, total: 1 }),
  ];
  assert.deepEqual(byInstance(rows), [
    { service: "a-svc", instance: "a-1", ageSec: 2.5, total: 1, buckets: [0, 1, 0, 0] },
    { service: "kotlin-api", instance: "k-1", ageSec: 2.5, total: 5, buckets: [1, 0, 1, 1] },
    { service: "kotlin-api", instance: "k-2", ageSec: 1.5, total: 0, buckets: [0, 0, 0, 0] },
  ]);
});

test("requests drops idle markers and sorts by elapsed, longest first", () => {
  const rows = [row({ elapsed: 10 }), row({ trace: "", elapsed: 0 }), row({ elapsed: 5000 })];
  assert.deepEqual(requests(rows).map((r) => r.elapsed), [5000, 10]);
});

test("activeSql binds every input and filters both the rows and the latest-snapshot subquery by scope", () => {
  const scope = scopeWhere({ service: "x'; DROP", instances: ["i"] });
  const sql = activeSql(scope.sql);
  assert.ok(!sql.includes("DROP"));
  assert.equal(sql.split("ServiceName = {service:String}").length - 1, 2);
  assert.equal(sql.split("Body = {body:String}").length - 1, 2);
  assert.match(sql, /LIMIT \{limit:UInt32\}/);
  // Endpoint links use the same id as the endpoints page, and every instance keeps a row under the LIMIT.
  assert.ok(sql.includes(ENDPOINT_ID_SQL.replace("SpanName", "name")));
  assert.match(sql, /ORDER BY nth = 1 DESC, elapsed DESC/);
});
