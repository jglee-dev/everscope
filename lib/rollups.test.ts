import { test } from "node:test";
import assert from "node:assert/strict";
import { backfillSql, mvDdl, parseBoundary, RAW_MAX_SECONDS, RAW_TTL_SECONDS, SERVICE_LIMITS, SERVICE_RANGES, spanSource } from "./rollups.ts";
import { parseWindow } from "./time-window.ts";
import { scopeWhere } from "./scope.ts";

test("spanSource: up to 1h reads raw spans, longer ranges read the rollup", () => {
  assert.equal(spanSource(900).table, "otel_traces");
  assert.equal(spanSource(RAW_MAX_SECONDS).table, "otel_traces");
  assert.equal(spanSource(21600).table, "everscope_span_1m");
  assert.equal(spanSource(604800).rollup, true);
  assert.equal(scopeWhere({ instances: ["a"] }, spanSource(86400).instance).sql, " AND instance IN {instances:Array(String)}");
});

test("SERVICE_RANGES: 30-100 points each, rollup buckets are whole minutes", () => {
  for (const [name, { seconds, step }] of Object.entries(SERVICE_RANGES)) {
    const points = seconds / step;
    assert.ok(points >= 30 && points <= 100, `${name}: ${points} points`);
    if (spanSource(seconds).rollup) assert.equal(step % 60, 0, name);
  }
});

test("MV and backfill split at the same boundary, and the boundary reads back", () => {
  const b = 1764740400;
  assert.match(mvDdl(b), /Timestamp >= toDateTime\(1764740400\)/);
  assert.match(backfillSql(b), /Timestamp < toDateTime\(1764740400\)/);
  assert.equal(parseBoundary(mvDdl(b)), b);
  // As system.tables prints it back.
  assert.equal(parseBoundary("... WHERE (SpanKind = 'Server') AND (Timestamp >= toDateTime(1764740400)) GROUP BY ..."), b);
  assert.equal(parseBoundary("CREATE MATERIALIZED VIEW x AS SELECT 1"), null);
});

test("spanSource: a window older than raw retention reads the rollup even when short", () => {
  const NOW = 1_796_000_000;
  const win = (age: number, seconds = 900) => parseWindow(String(NOW - age), String(NOW - age + seconds), 900, SERVICE_LIMITS, NOW);
  assert.equal(spanSource(win(900)).rollup, false);
  assert.equal(spanSource(win(RAW_TTL_SECONDS)).rollup, false);
  assert.equal(spanSource(win(RAW_TTL_SECONDS + 60)).rollup, true);
  assert.equal(spanSource(win(21600, 21600)).rollup, true);
});
