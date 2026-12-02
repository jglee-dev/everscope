import { test } from "node:test";
import assert from "node:assert/strict";
import { levelOf } from "./severity.ts";

test("levelOf maps OTel severity ranges", () => {
  assert.equal(levelOf(0), "info");
  assert.equal(levelOf(1), "trace");
  assert.equal(levelOf(5), "debug");
  assert.equal(levelOf(9), "info");
  assert.equal(levelOf(12), "info");
  assert.equal(levelOf(13), "warn");
  assert.equal(levelOf(17), "error");
  assert.equal(levelOf(20), "error");
  assert.equal(levelOf(21), "fatal");
  assert.equal(levelOf(24), "fatal");
});
