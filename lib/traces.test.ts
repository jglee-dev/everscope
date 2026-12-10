import { test } from "node:test";
import assert from "node:assert/strict";
import { cursorOf, parseTraceParams, traceIdOf, traceListSql, traceSearch, traceWhere } from "./traces.ts";

const NOW = 1_796_000_000;
const rel = (seconds: number) => ({ from: NOW - seconds, to: NOW, seconds, absolute: false, ignored: false, now: NOW });

test("parseTraceParams: defaults and whitelists", () => {
  assert.deepEqual(parseTraceParams({}, NOW), {
    service: undefined, instances: [], range: "1h", endpoint: undefined, min: undefined, max: undefined,
    status: "all", http: undefined, sort: "newest", before: undefined, w: rel(3600),
  });
  const bad = parseTraceParams({ range: "7d", status: "x", sort: "Duration; DROP", http: "600", min: "-1", max: "1e9", instance: "i" }, NOW);
  assert.deepEqual([bad.range, bad.status, bad.sort, bad.http, bad.min, bad.max, bad.instances], ["1h", "all", "newest", undefined, undefined, undefined, []]);
});

test("parseTraceParams: durations swap when min > max; http class or code; attr needs both parts", () => {
  const p = parseTraceParams({ min: "500", max: "20.5", http: "5XX", attr: "user.id", val: "" }, NOW);
  assert.deepEqual([p.min, p.max, p.http, p.attr], [20.5, 500, "5xx", undefined]);
  // Browser number inputs (step="any") may send exponents or long fractions: kept, rounded to µs.
  const q = parseTraceParams({ min: "1e3", max: "2000.00049" }, NOW);
  assert.deepEqual([q.min, q.max], [1000, 2000]);
  assert.equal(parseTraceParams({ http: "404" }, NOW).http, "404");
  assert.equal(parseTraceParams({ attr: "a", val: "b" }, NOW).val, "b");
});

test("parseTraceParams: cursor only for newest and well-formed", () => {
  const c = "1796000000000000000-0123456789abcdef";
  assert.equal(parseTraceParams({ before: c }, NOW).before, c);
  assert.equal(parseTraceParams({ before: c, sort: "slowest" }, NOW).before, undefined);
  assert.equal(parseTraceParams({ before: "1' OR 1" }, NOW).before, undefined);
});

test("traceSearch drops defaults and round-trips", () => {
  assert.equal(traceSearch(parseTraceParams({}, NOW)), "");
  const sp = { service: "a", instance: ["x"], range: "6h", endpoint: "GET /o/{id}", min: "10", status: "error", http: "5xx", attr: "k", val: "v", sort: "slowest" };
  const p = parseTraceParams(sp, NOW);
  const back = Object.fromEntries(new URLSearchParams(traceSearch(p)));
  assert.deepEqual(parseTraceParams({ ...back, instance: "x" }, NOW), p);
  assert.equal(traceSearch(p, { service: undefined, sort: "newest" }), "?range=6h&endpoint=GET+%2Fo%2F%7Bid%7D&min=10&status=error&http=5xx&attr=k&val=v");
});

test("traceIdOf accepts 32 hex only", () => {
  assert.equal(traceIdOf(" 0123456789ABCDEF0123456789abcdef "), "0123456789abcdef0123456789abcdef");
  assert.equal(traceIdOf("abc"), undefined);
  assert.equal(traceIdOf(undefined), undefined);
});

test("traceWhere binds every user value", () => {
  const p = parseTraceParams({ service: "a", endpoint: "x'y", min: "1.5", max: "2", status: "ok", http: "4xx", attr: "k'", val: "v'" }, NOW);
  const { sql, params } = traceWhere(p);
  assert.ok(!sql.includes("x'y") && !sql.includes("k'") && !sql.includes("v'"));
  assert.match(sql, /StatusCode != 'Error'/);
  assert.deepEqual(params, { seconds: 3600, service: "a", endpoint: "x'y", minNs: 1500000, maxNs: 2000000, httpLo: 400, httpHi: 499, attr: "k'", val: "v'" });
  assert.deepEqual(traceWhere(parseTraceParams({ http: "503" }, NOW)).params, { seconds: 3600, httpLo: 503, httpHi: 503 });
});

test("traceListSql: keyset cursor for newest, plain top-N for slowest", () => {
  const before = cursorOf({ ns: "1796000000000000000", spanId: "0123456789abcdef" });
  const n = traceListSql(parseTraceParams({ before }, NOW));
  assert.match(n.sql, /\(Timestamp, SpanId\) < /);
  assert.match(n.sql, /ORDER BY Timestamp DESC, SpanId DESC LIMIT/);
  assert.equal(n.params.beforeSpan, "0123456789abcdef");
  assert.equal(n.params.limit, 101);
  const s = traceListSql(parseTraceParams({ sort: "slowest" }, NOW));
  assert.match(s.sql, /ORDER BY Duration DESC LIMIT/);
});

test("absolute window: kept in links, bounded by {to} in SQL", () => {
  const p = parseTraceParams({ from: String(NOW - 7200), to: String(NOW - 3600) }, NOW);
  assert.equal(traceSearch(p), `?from=${NOW - 7200}&to=${NOW - 3600}`);
  const w = traceWhere(p);
  assert.match(w.sql, /Timestamp < toDateTime\(\{to:UInt32\}\)/);
  assert.equal(w.params.to, NOW - 3600);
});
