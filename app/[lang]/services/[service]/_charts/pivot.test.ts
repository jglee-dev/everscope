import { test } from "node:test";
import assert from "node:assert/strict";
import { lastFinite, pivot } from "./pivot.ts";

test("pivot aligns keys on the union of times and leaves gaps as NaN", () => {
  const { times, lines } = pivot([
    { k: "a", t: 60, v: 2 },
    { k: "b", t: 0, v: 5 },
    { k: "a", t: 0, v: 1 },
  ]);
  assert.deepEqual(times, [0, 60]);
  assert.deepEqual(lines.get("a"), [1, 2]);
  assert.deepEqual(lines.get("b"), [5, NaN]);
  assert.equal(lastFinite(lines.get("b")!), 5);
  assert.equal(lastFinite([NaN]), undefined);
});
