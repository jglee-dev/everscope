import { test } from "node:test";
import assert from "node:assert/strict";
import { anomalySql, compare, describe, detect, MIN_CALLS, ruleText, weekRange, weeksNote, type Metrics } from "./anomaly.ts";
import * as alertText from "../i18n/alerts.ts";
import * as anomalyText from "../i18n/anomaly.ts";

const m = (o: Partial<Metrics>): Metrics => ({ calls: 1000, cpm: 100, errPct: 1, p95: 200, ...o });
const kinds = (cur: Partial<Metrics>, base: Partial<Metrics> = {}) => compare(m(cur), m(base)).map((a) => a.kind);

test("compare: latency needs 2x and +100 ms", () => {
  assert.deepEqual(kinds({ p95: 400 }), ["latency"]);
  assert.deepEqual(kinds({ p95: 399 }), []);
  assert.deepEqual(kinds({ p95: 100 }, { p95: 40 }), [], "2.5x but only +60 ms");
});

test("compare: errors need +5 pp and 3x, a zero baseline counting as 0.5%", () => {
  assert.deepEqual(kinds({ errPct: 6 }), ["errors"]);
  assert.deepEqual(kinds({ errPct: 5.9 }), [], "+4.9 pp");
  assert.deepEqual(kinds({ errPct: 20 }, { errPct: 10 }), [], "+10 pp but only 2x");
  assert.deepEqual(kinds({ errPct: 5 }, { errPct: 0 }), ["errors"], "0 -> 5%: +5 pp and 10x the 0.5% floor");
  assert.deepEqual(kinds({ errPct: 4.9 }, { errPct: 0 }), []);
});

test("compare: traffic drop and spike", () => {
  assert.deepEqual(kinds({ cpm: 50 }), ["drop"]);
  assert.deepEqual(kinds({ cpm: 51 }), []);
  assert.deepEqual(kinds({ calls: 0, cpm: 0, p95: 0, errPct: 0 }), ["drop"], "silent: a drop needs no current sample");
  assert.deepEqual(kinds({ calls: 0, cpm: 0 }, { cpm: 0.9 }), [], "usual under 1 call/min");
  assert.deepEqual(kinds({ cpm: 300 }), ["spike"]);
  assert.deepEqual(kinds({ cpm: 299 }), []);
});

test("compare: below MIN_CALLS only a drop can fire", () => {
  assert.deepEqual(kinds({ calls: MIN_CALLS - 1, p95: 5000, errPct: 50, cpm: 1000 }), []);
  assert.deepEqual(kinds({ calls: MIN_CALLS - 1, cpm: 10 }), ["drop"]);
});

test("detect: median of the qualifying weeks, 'no baseline' when none qualifies", () => {
  const row = (service: string, wk: number, calls: number, p95: number, errors = 0) => ({ service, wk, calls, errors, p95 });
  const [a, b] = detect(
    [
      row("a", 0, 600, 900, 60),
      row("a", 1, 600, 100),
      row("a", 2, 49, 5000), // too few calls: ignored
      row("a", 3, 1200, 300),
      row("b", 0, 600, 100),
    ],
    600,
  );
  assert.deepEqual(a.weeks, [1, 3]);
  assert.deepEqual(a.baseline, { calls: 900, cpm: 90, errPct: 0, p95: 200 });
  assert.deepEqual(a.current, { calls: 600, cpm: 60, errPct: 10, p95: 900 });
  assert.deepEqual(a.anomalies.map((x) => x.kind), ["latency", "errors"]);
  assert.equal(b.baseline, undefined);
  assert.deepEqual(b.anomalies, []);

  const [gone] = detect([row("c", 1, 600, 100), row("c", 2, 600, 100)], 600);
  assert.deepEqual(gone.current, { calls: 0, cpm: 0, errPct: 0, p95: 0 });
  assert.deepEqual(gone.anomalies, [{ kind: "drop", cur: 0, base: 60 }], "no current rows: silent");
});

test("anomalySql binds every value and bounds every week window", () => {
  const rel = anomalySql({ seconds: 900 });
  assert.deepEqual(rel.params, { seconds: 900 });
  assert.ok(rel.sql.includes("intDiv(toUnixTimestamp(now()) - 10, 60) * 60 AS e"));
  assert.equal(rel.sql.match(/ts >= toDateTime\(e - len - \d+\) AND ts < toDateTime\(e - \d+\)/g)?.length, 4);
  const abs = anomalySql({ seconds: 3600, absolute: true, to: 1000 }, "a'b");
  assert.deepEqual(abs.params, { seconds: 3600, to: 1000, service: "a'b" });
  assert.ok(abs.sql.includes("least({to:UInt32}, intDiv(toUnixTimestamp(now()) - 10, 60) * 60) AS e") && abs.sql.includes("ServiceName = {service:String}") && !abs.sql.includes("a'b"));
});

test("describe: chip text and tooltip per kind", () => {
  assert.deepEqual(describe({ kind: "latency", cur: 310, base: 100 }, "ko"), { chip: "p95 3.1× 평소", label: "응답 시간 (p95)", values: "현재 310 ms, 평소 100 ms", detail: "응답 시간 (p95): 현재 310 ms, 평소 100 ms" });
  assert.equal(describe({ kind: "errors", cur: 8.4, base: 0.4 }, "ko").chip, "에러율 +8%p");
  assert.equal(describe({ kind: "drop", cur: 38, base: 100 }, "ko").chip, "트래픽 -62%");
  assert.equal(describe({ kind: "drop", cur: 38, base: 100 }, "en").detail, "Traffic drop: now 38/min, usual 100/min");
  assert.equal(describe({ kind: "spike", cur: 350, base: 100 }, "en").chip, "Traffic 3.5× usual");
  assert.ok(weeksNote([1, 3], "ko").startsWith("평소 = 1·3주 전"));
});

test("rule and hint texts are filled from the constants", () => {
  assert.equal(
    ruleText(alertText.en.anomalyRule),
    "Vs the same time 1-3 weeks ago: p95 ≥ 2× and +100 ms, error rate +5 pp and ≥ 3×, or traffic ≤ 50% or ≥ 3×, in two evaluations in a row",
  );
  for (const s of [ruleText(alertText.ko.anomalyRule), weekRange(anomalyText.ko.noBaselineHint), weekRange(anomalyText.en.noBaselineHint)])
    assert.ok(!/\{(w0|w1|lr|lm|ep|er|d|s)\}/.test(s), s);
});
