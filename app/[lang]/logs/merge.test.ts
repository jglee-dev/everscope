import { test } from "node:test";
import assert from "node:assert/strict";
import { fresh, merge } from "./merge.ts";

const r = (id: string, ms: number) => ({ id, ms });

test("merge dedupes the overlap and keeps newest first, equal timestamps included", () => {
  const current = [r("c", 30), r("b", 20), r("a", 20)];
  const incoming = [r("e", 40), r("d", 30), r("c", 30), r("b", 20)];
  assert.deepEqual(merge(current, incoming).map((x) => x.id), ["e", "c", "d", "b", "a"]);
});

test("merge places a late row by its timestamp and caps the length", () => {
  const out = merge([r("c", 30), r("a", 10)], [r("late", 20)], 2);
  assert.deepEqual(out.map((x) => x.id), ["c", "late"]);
});

test("fresh drops rows already shown or already buffered", () => {
  assert.deepEqual(fresh([r("x", 3), r("y", 2), r("z", 1)], [r("y", 2)], [r("z", 1)]), [r("x", 3)]);
});
