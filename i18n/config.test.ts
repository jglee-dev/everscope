// Run: node --test i18n/config.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { pickLocale } from "./config.ts";

test("pickLocale", () => {
  assert.equal(pickLocale("ko-KR,ko;q=0.9,en;q=0.8"), "ko");
  assert.equal(pickLocale("en-US,en;q=0.9"), "en");
  assert.equal(pickLocale("fr-FR,en;q=0.5,ko;q=0.7"), "ko"); // highest-q supported wins
  assert.equal(pickLocale("ja,ko;q=0"), "ko"); // q=0 excluded, falls back to default
  assert.equal(pickLocale("fr"), "ko");
  assert.equal(pickLocale(null), "ko");
  assert.equal(pickLocale("*"), "ko");
});
