// Run: node "app/[lang]/traces/[traceId]/tree.test.ts"
import { test } from "node:test";
import assert from "node:assert/strict";
import { buildTree, logsBySpan } from "./tree.ts";

test("buildTree", () => {
  const s = (SpanId: string, ParentSpanId: string, StartNs: number) => ({ SpanId, ParentSpanId, StartNs });
  const out = buildTree([s("c", "a", 5), s("b", "a", 2), s("a", "", 0), s("x", "gone", 1), s("d", "b", 3)]);
  assert.deepEqual(
    out.map((x) => `${x.SpanId}${x.depth}`),
    ["a0", "b1", "d2", "c1", "x0"], // orphan x at top level, after a by start
  );
});

test("logsBySpan", () => {
  const l = (SpanId: string, SeverityNumber: number) => ({ SpanId, SeverityNumber });
  const out = logsBySpan([l("a", 9), l("a", 17), l("a", 13), l("b", 9)]);
  assert.deepEqual(Object.fromEntries(out), { a: { n: 3, max: 17 }, b: { n: 1, max: 9 } });
});
