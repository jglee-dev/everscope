import { test } from "node:test";
import assert from "node:assert/strict";
import { currentScope, logsHref, scopeHref } from "./scope-url.ts";

const sp = (s: string) => new URLSearchParams(s);

test("currentScope reads the service from the path first, then ?service", () => {
  assert.deepEqual(currentScope("/ko/services/kotlin%20api", sp("instance=k-1&service=x")), { service: "kotlin api", instance: "k-1" });
  assert.deepEqual(currentScope("/ko/logs", sp("service=a&instance=a-1")), { service: "a", instance: "a-1" });
  assert.deepEqual(currentScope("/ko", sp("")), { service: undefined, instance: undefined });
});

test("on logs the scope updates the query, drops the cursor and keeps other filters", () => {
  assert.equal(scopeHref("/ko/logs", sp("q=err&before=123&service=a&instance=a-1"), { service: "b" }), "/ko/logs?q=err&service=b");
  assert.equal(scopeHref("/ko/logs", sp("service=a"), { service: "a", instance: "a-2" }), "/ko/logs?service=a&instance=a-2");
  assert.equal(scopeHref("/en/logs", sp("service=a&instance=a-1"), {}), "/en/logs");
});

test("on a service page the path changes and range is kept", () => {
  assert.equal(scopeHref("/ko/services/a", sp("range=1h&instance=a-1"), { service: "a", instance: "a-2" }), "/ko/services/a?range=1h&instance=a-2");
  assert.equal(scopeHref("/ko/services/a", sp("range=1h"), { service: "b/c" }), "/ko/services/b%2Fc?range=1h");
  assert.equal(scopeHref("/ko/services/a", sp("range=1h"), {}), "/ko");
});

test("on the dashboard and trace pages a service opens its page", () => {
  assert.equal(scopeHref("/ko", sp(""), { service: "a" }), "/ko/services/a");
  assert.equal(scopeHref("/en/traces/abc", sp("range=1h"), { service: "a" }), "/en/services/a");
  assert.equal(scopeHref("/en/traces/abc", sp(""), {}), "/en");
});

test("logsHref carries service and instance, instance only with a service", () => {
  assert.equal(logsHref("ko", { service: "a", instance: "a-1" }), "/ko/logs?service=a&instance=a-1");
  assert.equal(logsHref("ko", { instance: "a-1" }), "/ko/logs");
});
