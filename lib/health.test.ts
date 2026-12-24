import { test } from "node:test";
import assert from "node:assert/strict";
import { checkHealth, DISK_LOW, DISK_OK, diskBelow, formatBytes, growthPerDay, health, ingestState, rollupState, schedulerState, toIngest, type Health, type SignalRow } from "./health.ts";

const row = (signal: SignalRow["signal"], ago: number, minutes = ago < 300 ? 5 : 0): SignalRow => ({ signal, ago, rows5m: minutes * 10, minutes });
const up = { uptime: 86400, rollups: 3 };

test("ingestState: newest arrival over all signals, startup grace, never-any-data and a long outage", () => {
  assert.equal(ingestState(toIngest([row("traces", 9000), row("metrics", 299)], up)), "ok", "one fresh signal is enough");
  assert.equal(ingestState(toIngest([row("traces", 300), row("logs", 9000)], up)), "stale");
  assert.equal(ingestState(toIngest([row("traces", 9000)], { ...up, uptime: 299 })), "ok", "ClickHouse just started");
  assert.equal(ingestState(toIngest([], { uptime: 86400, rollups: 0 })), "none", "fresh install");
  assert.equal(ingestState(toIngest([], up)), "stale", "raw data expired, the rollup remembers");
});

test("checkHealth: status per state, and only enums whatever the error says", async () => {
  assert.deepEqual(await checkHealth(async () => toIngest([row("logs", 3)], up)), { status: "ok", database: "ok", ingest: "ok" });
  assert.deepEqual(await checkHealth(async () => toIngest([row("logs", 400)], up)), { status: "degraded", database: "ok", ingest: "stale" });
  assert.deepEqual(await checkHealth(async () => toIngest([], { uptime: 9000, rollups: 0 })), { status: "ok", database: "ok", ingest: "none" });
  assert.deepEqual(await checkHealth(() => Promise.reject(new Error("ClickHouse 500: secret-host"))), { status: "down", database: "down", ingest: "unknown" });
});

test("health: concurrent and repeated calls share one check for 10 s", async () => {
  let n = 0;
  const check = async (): Promise<Health> => (n++, { status: "ok", database: "ok", ingest: "ok" });
  await Promise.all([health(1000, check), health(1000, check), health(10_999, check)]);
  assert.equal(n, 1);
  await health(11_000, check);
  assert.equal(n, 2);
});

test("diskBelow: share or absolute floor, with a gap between firing and recovering", () => {
  const d = (free: number, total: number) => ({ name: "default", free, total });
  assert.ok(diskBelow(d(9.9e9, 100e9), DISK_LOW));
  assert.ok(!diskBelow(d(11e9, 100e9), DISK_LOW) && diskBelow(d(11e9, 100e9), DISK_OK), "between the limits");
  assert.ok(diskBelow(d(4e9, 20e9), DISK_LOW), "20% but under the floor");
});

test("growthPerDay: per table over the time it covers; wrong sender clocks and too little data", () => {
  const now = 1_000_000_000;
  const t = (name: string, bytes: number, age: number) => ({ name, rows: 1, bytes, oldest: age && now - age, now });
  assert.equal(growthPerDay([t("otel_traces", 300, 3 * 86400), t("otel_logs", 50, 43200), t("everscope_span_1m", 9e9, 86400), t("everscope_users", 9, 0)]), 200);
  assert.equal(growthPerDay([t("otel_traces", 400, 400 * 86400)]), 100, "spans dated years back count as the 4 days that can be stored");
  assert.equal(growthPerDay([t("otel_traces", 400, 600)]), undefined);
  assert.equal(growthPerDay([]), undefined);
});

test("formatBytes", () => {
  assert.equal(formatBytes(0, "en"), "0 kB");
  assert.equal(formatBytes(983, "ko"), "1kB");
  assert.equal(formatBytes(439_308_779_520, "en"), "439.3 GB");
  assert.equal(formatBytes(1500, "ko"), "1.5kB");
});

test("rollupState and schedulerState: boundaries", () => {
  assert.equal(rollupState(undefined), "unread");
  assert.equal(rollupState({ raw: 0, rollup: 0 }), "idle");
  assert.equal(rollupState({ raw: 6000, rollup: 0 }), "missing");
  assert.equal(rollupState({ raw: 6060, rollup: 6000 }), "ok");
  assert.equal(rollupState({ raw: 6120, rollup: 6000 }), "lag");
  const run = { at: 1_000_000, ms: 50, ok: true, everySec: 60 };
  assert.equal(schedulerState(undefined, 1000), "never");
  assert.equal(schedulerState({ ...run, ok: false }, 1000), "failed");
  assert.equal(schedulerState(run, 1180), "ok");
  assert.equal(schedulerState(run, 1181), "late");
});
