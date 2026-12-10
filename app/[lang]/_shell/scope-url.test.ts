import { test } from "node:test";
import assert from "node:assert/strict";
import { currentScope, scopedHref, scopeHref } from "./scope-url.ts";

const sp = (s: string) => new URLSearchParams(s);

test("currentScope reads the service from the path first, then ?service, and every ?instance", () => {
  assert.deepEqual(currentScope("/ko/services/kotlin%20api", sp("instance=k-1&service=x")), { service: "kotlin api", instances: ["k-1"] });
  assert.deepEqual(currentScope("/ko/logs", sp("service=a&instance=a-1&instance=a-2&instance=a-1")), { service: "a", instances: ["a-1", "a-2"] });
  assert.deepEqual(currentScope("/ko", sp("")), { service: undefined, instances: [] });
});

test("on logs the scope updates the query, drops the cursor and keeps other filters", () => {
  assert.equal(scopeHref("/ko/logs", sp("q=err&before=123&service=a&instance=a-1"), { service: "b" }), "/ko/logs?q=err&service=b");
  assert.equal(scopeHref("/ko/logs", sp("service=a"), { service: "a", instances: ["a-1", "a-2"] }), "/ko/logs?service=a&instance=a-1&instance=a-2");
  assert.equal(scopeHref("/en/logs", sp("service=a&instance=a-1"), {}), "/en/logs");
});

test("on a service page the path changes and range is kept", () => {
  assert.equal(
    scopeHref("/ko/services/a", sp("range=1h&instance=a-1"), { service: "a", instances: ["a-2", "a-3"] }),
    "/ko/services/a?range=1h&instance=a-2&instance=a-3",
  );
  assert.equal(scopeHref("/ko/services/a", sp("range=1h&instance=a-1"), { service: "b/c" }), "/ko/services/b%2Fc?range=1h");
  assert.equal(scopeHref("/ko/services/a", sp("range=1h"), {}), "/ko");
});

test("instances are dropped without a service", () => {
  assert.equal(scopeHref("/ko/logs", sp(""), { instances: ["x"] }), "/ko/logs");
});

test("on the dashboard a service opens its page", () => {
  assert.equal(scopeHref("/ko", sp(""), { service: "a" }), "/ko/services/a");
  assert.equal(scopeHref("/ko", sp(""), {}), "/ko");
});

test("trace search keeps its filters and drops the cursor; a trace page goes back to the search", () => {
  assert.equal(scopeHref("/ko/traces", sp("range=6h&before=1-ab&service=a&instance=a-1"), { service: "b" }), "/ko/traces?range=6h&service=b");
  // An endpoint is one service's SpanName: dropped when the service changes, kept for an instance-only change.
  assert.equal(scopeHref("/ko/traces", sp("service=a&endpoint=GET+%2Fx"), { service: "b" }), "/ko/traces?service=b");
  assert.equal(scopeHref("/ko/traces", sp("service=a&endpoint=GET+%2Fx"), { service: "a", instances: ["a-1"] }), "/ko/traces?service=a&endpoint=GET+%2Fx&instance=a-1");
  assert.equal(scopeHref("/en/traces/abc", sp("range=1h"), { service: "a" }), "/en/traces?service=a");
  assert.equal(scopeHref("/en/traces/abc", sp(""), {}), "/en/traces");
  assert.equal(scopedHref("ko", "traces", { service: "a", instances: ["a-1"] }), "/ko/traces?service=a&instance=a-1");
});

test("scopedHref carries service and every instance, instances only with a service", () => {
  assert.equal(scopedHref("ko", "logs", { service: "a", instances: ["a-1", "a-2"] }), "/ko/logs?service=a&instance=a-1&instance=a-2");
  assert.equal(scopedHref("ko", "errors", { instances: ["a-1"] }), "/ko/errors");
  assert.equal(scopedHref("en", "calls", { service: "a", instances: [] }), "/en/calls?service=a");
});

test("errors and calls keep their query like logs; a detail page goes back to its list", () => {
  assert.equal(scopeHref("/ko/errors", sp("range=1h&service=a"), { service: "b" }), "/ko/errors?range=1h&service=b");
  assert.equal(scopeHref("/ko/calls", sp("kind=http&service=a"), {}), "/ko/calls?kind=http");
  assert.equal(scopeHref("/ko/errors/abc123", sp("range=1h&service=a"), { service: "b" }), "/ko/errors?service=b");
  assert.equal(scopeHref("/ko/endpoints", sp("range=7d&sort=p95&service=a"), { service: "b" }), "/ko/endpoints?range=7d&sort=p95&service=b");
  assert.equal(scopeHref("/ko/endpoints/abc123", sp("range=7d&service=a"), { service: "b" }), "/ko/endpoints?service=b");
  assert.equal(scopedHref("en", "endpoints", { service: "a", instances: ["a-1"] }), "/en/endpoints?service=a&instance=a-1");
  assert.equal(scopeHref("/ko/slo/0123456789abcdef", sp("service=a"), { service: "b" }), "/ko/slo?service=b");
});

test("alerts keep range and rule; the settings page goes back to the alert list", () => {
  assert.equal(scopeHref("/ko/alerts", sp("range=30d&rule=instance_down&service=a"), { service: "b" }), "/ko/alerts?range=30d&rule=instance_down&service=b");
  assert.equal(scopeHref("/ko/alerts/settings", sp(""), { service: "b" }), "/ko/alerts?service=b");
  assert.equal(scopedHref("ko", "alerts", { service: "a", instances: ["a-1"] }), "/ko/alerts?service=a&instance=a-1");
});

test("active service takes the scope as a query but no time window", () => {
  assert.equal(scopeHref("/ko/active", sp("service=a&instance=a-1"), { service: "b" }), "/ko/active?service=b");
  assert.equal(scopedHref("ko", "active", { service: "a", instances: ["a-1"] }, sp("from=1796000000&to=1796001800")), "/ko/active?service=a&instance=a-1");
});

test("an absolute time window (from/to) survives scope changes and sidebar links to windowed pages", () => {
  const w = "from=1796000000&to=1796001800";
  assert.equal(scopeHref("/ko/services/a", sp(`range=1h&${w}&instance=a-1`), { service: "b" }), `/ko/services/b?range=1h&${w}`);
  assert.equal(scopeHref("/ko/calls", sp(`${w}&service=a`), { service: "b" }), `/ko/calls?${w}&service=b`);
  assert.equal(scopeHref("/ko/errors/abc123", sp(`range=1h&${w}&service=a`), { service: "b" }), `/ko/errors?${w}&service=b`);
  assert.equal(scopeHref("/ko/slo/0123456789abcdef", sp(`${w}&service=a`), { service: "b" }), "/ko/slo?service=b");
  assert.equal(scopedHref("ko", "logs", { service: "a", instances: [] }, sp(`${w}&range=6h`)), `/ko/logs?service=a&${w}`);
  assert.equal(scopedHref("ko", "alerts", { service: "a", instances: [] }, sp(w)), "/ko/alerts?service=a");
  assert.equal(scopedHref("ko", "traces", { instances: [] }, sp("from=1")), "/ko/traces");
});
