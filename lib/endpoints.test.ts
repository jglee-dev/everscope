import { test } from "node:test";
import assert from "node:assert/strict";
import { callRange, detailSql, endpointSearch, headSql, listSql, parseEndpointParams, traceRange } from "./endpoints.ts";
import { spanSource } from "./rollups.ts";

test("parseEndpointParams: defaults and whitelists", () => {
  assert.deepEqual(parseEndpointParams({}), { service: undefined, instances: [], range: "1h", sort: "total", q: "" });
  const p = parseEndpointParams({ range: "7d", sort: "p95", q: " /orders ", service: "a", instance: ["x", "y"] });
  assert.deepEqual(p, { service: "a", instances: ["x", "y"], range: "7d", sort: "p95", q: "/orders" });
  const bad = parseEndpointParams({ range: "30d", sort: "avg; DROP", instance: "x" });
  assert.deepEqual([bad.range, bad.sort, bad.instances], ["1h", "total", []]);
});

test("endpointSearch: drops defaults, keeps scope, overrides apply", () => {
  const p = parseEndpointParams({ service: "a", instance: "x", q: "get", range: "6h" });
  assert.equal(endpointSearch(p), "?range=6h&q=get&service=a&instance=x");
  assert.equal(endpointSearch(p, { sort: "calls", q: "" }), "?range=6h&sort=calls&service=a&instance=x");
  assert.equal(endpointSearch(parseEndpointParams({})), "");
});

test("7d maps to the longest raw range of trace search and calls", () => {
  assert.deepEqual([traceRange("7d"), traceRange("6h"), callRange("7d"), callRange("15m")], ["72h", "6h", "24h", "15m"]);
});

test("SQL: user text is bound; 7d reads the rollup, raw-only parts clip to 72h", () => {
  const p = parseEndpointParams({ service: "x'; DROP", instance: "i", sort: "errors", range: "7d" });
  const src = spanSource(604800);
  const list = listSql(src, p);
  assert.match(list.sql, /FROM everscope_span_1m/);
  assert.match(list.sql, /ORDER BY errors DESC/);
  assert.doesNotMatch(list.sql, /DROP/);
  assert.deepEqual(list.params, { seconds: 604800, q: "", service: "x'; DROP", instances: ["i"] });
  assert.match(headSql(src, p, "ab").sql, /cityHash64\(ServiceName, SpanName\)\)\) = \{id:String\}/);
  const d = detailSql(src, p, "s", "GET /x'");
  assert.doesNotMatch(Object.values(d).map((q) => q.sql).join(), /GET \/x/);
  assert.equal(d.sql.params.seconds, 259200);
  assert.equal(d.chart.params.seconds, 604800);
  assert.match(d.http.sql, /^WITH txn AS \(SELECT TraceId[\s\S]*LIMIT 5000\)[\s\S]*TraceId IN \(SELECT TraceId FROM txn\)/);
});
