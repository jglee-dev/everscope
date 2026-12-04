import { test } from "node:test";
import assert from "node:assert/strict";
import { authority, callSearch, callSource, formatMs, hostService, listSql, parseCallParams, pathTemplate } from "./calls.ts";

test("parseCallParams: defaults and whitelists", () => {
  assert.deepEqual(parseCallParams({}), { service: undefined, instances: [], kind: "sql", range: "1h", sort: "total", q: "" });
  const p = parseCallParams({ kind: "http", range: "24h", sort: "p95", q: "  orders ", service: "a", instance: ["x", "y"] });
  assert.deepEqual(p, { service: "a", instances: ["x", "y"], kind: "http", range: "24h", sort: "p95", q: "orders" });
  const bad = parseCallParams({ kind: "ftp", range: "7d", sort: "Duration; DROP" });
  assert.deepEqual([bad.kind, bad.range, bad.sort], ["sql", "1h", "total"]);
});

test("callSearch: drops defaults, keeps scope, overrides apply", () => {
  const p = parseCallParams({ service: "a", instance: ["x"], q: "sel" });
  assert.equal(callSearch(p), "?q=sel&service=a&instance=x");
  assert.equal(callSearch(p, { kind: "http", q: "" }), "?kind=http&service=a&instance=x");
  assert.equal(callSearch(parseCallParams({})), "");
});

test("pathTemplate: numbers, UUIDs and long hex become {id}", () => {
  assert.equal(pathTemplate("/orders/18"), "/orders/{id}");
  assert.equal(pathTemplate("/a/1/2"), "/a/{id}/{id}");
  assert.equal(pathTemplate("/u/3a6c6677-a60e-45e1-873f-5df8e9d36bcd/x"), "/u/{id}/x");
  assert.equal(pathTemplate("/blob/0123456789abcdef0123"), "/blob/{id}");
  assert.equal(pathTemplate("/v2/cafe/abc123"), "/v2/cafe/abc123");
  assert.equal(pathTemplate("/"), "/");
});

test("authority: host[:port] from a URL", () => {
  assert.equal(authority("http://kotlin-api-2:8080/orders/1?x=1"), "kotlin-api-2:8080");
  assert.equal(authority("https://u:p@example.com/x"), "example.com");
  assert.equal(authority("not a url"), "");
});

test("hostService: matches instance id or service name, ignoring the port", () => {
  const known = [{ service: "kotlin-api", instance: "kotlin-api-2" }];
  assert.equal(hostService("kotlin-api-2:8080", known), "kotlin-api");
  assert.equal(hostService("kotlin-api", known), "kotlin-api");
  assert.equal(hostService("example.com:443", known), undefined);
  assert.equal(hostService("", known), undefined);
});

test("formatMs: ms under a second, s above", () => {
  assert.equal(formatMs(12.34, "en"), "12.3 ms");
  assert.equal(formatMs(2500, "en"), "2.5 s");
});

test("SQL: scope and user text are bound, never interpolated", () => {
  const src = callSource({ kind: "http", range: "6h", service: "x'; DROP", instances: ["i"] });
  assert.match(src.sql, /ServiceName = \{service:String\}/);
  assert.doesNotMatch(src.sql, /DROP/);
  assert.deepEqual(src.params, { seconds: 21600, step: 300, service: "x'; DROP", instances: ["i"] });
  assert.match(listSql(src.sql, "p95"), /ORDER BY p95 DESC/);
});
