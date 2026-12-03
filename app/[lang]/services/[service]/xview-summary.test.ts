import { test } from "node:test";
import assert from "node:assert/strict";
import { summarize } from "./xview-summary.ts";

test("summarize: empty selection", () => {
  assert.equal(summarize([]), null);
});

test("summarize: ranges, errors, avg, nearest-rank p95", () => {
  const pts = Array.from({ length: 20 }, (_, i) => ({ ts: 1000 + i, durationMs: i + 1, error: i % 5 === 0 }));
  assert.deepEqual(summarize(pts), { t0: 1000, t1: 1019, dMin: 1, dMax: 20, errors: 4, avg: 10.5, p95: 19 });
  assert.equal(summarize([{ ts: 5, durationMs: 7, error: false }])!.p95, 7);
});
