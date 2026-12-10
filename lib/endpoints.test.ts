import { test } from "node:test";
import assert from "node:assert/strict";
import { callRange, detailSql, endpointSearch, headSql, listSql, parseEndpointParams, traceRange } from "./endpoints.ts";
import { spanSource } from "./rollups.ts";

const NOW = 1_796_000_000;
const rel = (seconds: number) => ({ from: NOW - seconds, to: NOW, seconds, absolute: false, ignored: false, now: NOW });

test("parseEndpointParams: defaults and whitelists", () => {
  assert.deepEqual(parseEndpointParams({}, NOW), { service: undefined, instances: [], range: "1h", sort: "total", q: "", w: rel(3600) });
  const p = parseEndpointParams({ range: "7d", sort: "p95", q: " /orders ", service: "a", instance: ["x", "y"] }, NOW);
  assert.deepEqual(p, { service: "a", instances: ["x", "y"], range: "7d", sort: "p95", q: "/orders", w: rel(604800) });
  const bad = parseEndpointParams({ range: "30d", sort: "avg; DROP", instance: "x" }, NOW);
  assert.deepEqual([bad.range, bad.sort, bad.instances], ["1h", "total", []]);
});

test("endpointSearch: drops defaults, keeps scope, overrides apply", () => {
  const p = parseEndpointParams({ service: "a", instance: "x", q: "get", range: "6h" }, NOW);
  assert.equal(endpointSearch(p), "?range=6h&q=get&service=a&instance=x");
  assert.equal(endpointSearch(p, { sort: "calls", q: "" }), "?range=6h&sort=calls&service=a&instance=x");
  assert.equal(endpointSearch(parseEndpointParams({}, NOW)), "");
});

test("7d maps to the longest raw range of trace search and calls", () => {
  assert.deepEqual([traceRange("7d"), traceRange("6h"), callRange("7d"), callRange("15m")], ["72h", "6h", "24h", "15m"]);
});

test("SQL: user text is bound; 7d reads the rollup, raw-only parts clip to 72h", () => {
  const p = parseEndpointParams({ service: "x'; DROP", instance: "i", sort: "errors", range: "7d" }, NOW);
  const src = spanSource(604800);
  const list = listSql(src, p);
  assert.match(list.sql, /FROM everscope_span_1m/);
  assert.match(list.sql, /ORDER BY errors DESC/);
  assert.doesNotMatch(list.sql, /DROP/);
  assert.deepEqual(list.params, { seconds: 604800, q: "", service: "x'; DROP", instances: ["i"] });
  assert.match(headSql(src, p, "ab").sql, /cityHash64\(ServiceName, SpanName\)\)\) = \{id:String\}/);
  const d = detailSql(src, p, "s", "GET /x'");
  assert.doesNotMatch([d.chart, d.instances, d.sql, d.http, d.slowest].map((q) => q.sql).join(), /GET \/x/);
  assert.equal(d.raw, true);
  assert.equal(d.sql.params.seconds, 259200);
  assert.equal(d.chart.params.seconds, 604800);
  assert.match(d.http.sql, /^WITH txn AS \(SELECT TraceId[\s\S]*LIMIT 5000\)[\s\S]*TraceId IN \(SELECT TraceId FROM txn\)/);
});

test("absolute window: rollup by age, bounded SQL, raw-only parts clipped to retention", () => {
  const p = parseEndpointParams({ service: "a", range: "15m", from: String(NOW - 4 * 86400), to: String(NOW - 4 * 86400 + 1800) }, NOW);
  assert.equal(p.w.absolute, true);
  assert.equal(endpointSearch(p), `?range=15m&service=a&from=${NOW - 4 * 86400}&to=${NOW - 4 * 86400 + 1800}`);
  assert.equal(endpointSearch(p, { range: "6h", w: undefined }), "?range=6h&service=a");
  const src = spanSource(p.w);
  assert.equal(src.rollup, true);
  const d = detailSql(src, p, "a", "GET /x");
  assert.match(d.chart.sql, /ts < toDateTime\(\{to:UInt32\}\)/);
  assert.match(d.chart.sql, /WITH FILL FROM intDiv\(\(\{to:UInt32\} - \{seconds:UInt32\}\)/);
  assert.deepEqual([d.chart.params.seconds, d.chart.params.to, d.chart.params.step], [1800, NOW - 4 * 86400 + 1800, 60]);
  assert.equal(d.slowest.params.seconds, 0); // entirely before raw retention: nothing
  assert.equal(d.raw, false); // so the page skips downstream and slowest
  const recent = detailSql(spanSource(1800), parseEndpointParams({ service: "a", from: String(NOW - 7200), to: String(NOW - 5400) }, NOW), "a", "GET /x");
  assert.match(recent.http.sql, /Timestamp >= \(SELECT min\(t\) FROM txn\) AND Timestamp < toDateTime\(\{to:UInt32\}\) \+ INTERVAL 10 MINUTE/);
});
