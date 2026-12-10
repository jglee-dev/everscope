import { test } from "node:test";
import assert from "node:assert/strict";
import { clipWindow, fillSql, parseWindow, setWindow, windowParams, windowStart, windowStep, windowWhere, withWindow, zoomWindow } from "./time-window.ts";

const NOW = 1_796_000_000;
const RAW = { max: 86400, oldest: 72 * 3600 };
const parse = (from?: string, to?: string, limits = RAW) => parseWindow(from, to, 3600, limits, NOW);

test("parseWindow: relative range ending now when from/to are absent", () => {
  assert.deepEqual(parse(), { from: NOW - 3600, to: NOW, seconds: 3600, absolute: false, ignored: false, now: NOW });
});

test("parseWindow: a valid absolute window replaces the range", () => {
  const w = parse(String(NOW - 86400), String(NOW - 84600));
  assert.deepEqual(w, { from: NOW - 86400, to: NOW - 84600, seconds: 1800, absolute: true, ignored: false, now: NOW });
  // A little past now is fine (clock drift), and exactly the page's max span.
  assert.equal(parse(String(NOW - 86340), String(NOW + 60)).absolute, true);
});

test("parseWindow: invalid, too short, too long, too old or future windows fall back to the range", () => {
  const bad = [
    ["abc", String(NOW)], // not a number
    [String(NOW - 600), undefined], // one side only
    [String(NOW), String(NOW - 600)], // reversed
    [String(NOW - 59), String(NOW)], // under a minute
    [String(NOW - 86401), String(NOW)], // longer than the page's longest range
    [String(NOW - 73 * 3600), String(NOW - 72.5 * 3600)], // older than raw retention
    [String(NOW), String(NOW + 3600)], // in the future
    ["-60", "0"],
    ["1.5", "100"],
  ];
  for (const [f, t] of bad) {
    const w = parse(f, t);
    assert.equal(w.absolute, false, `${f}..${t}`);
    assert.equal(w.ignored, true, `${f}..${t}`);
    assert.equal(w.seconds, 3600);
  }
  // The rollup-backed pages reach further back.
  assert.equal(parse(String(NOW - 80 * 86400), String(NOW - 80 * 86400 + 600), { max: 604800, oldest: 90 * 86400 }).absolute, true);
});

test("setWindow / withWindow: only absolute windows reach the URL; the cursor is dropped", () => {
  assert.equal(setWindow(new URLSearchParams("range=6h"), parse()).toString(), "range=6h");
  assert.equal(setWindow(new URLSearchParams("range=6h"), parse(String(NOW - 600), String(NOW))).toString(), `range=6h&from=${NOW - 600}&to=${NOW}`);
  assert.equal(withWindow("range=6h&before=5&from=1&to=2", { from: 10, to: 100 }), "range=6h&from=10&to=100");
  assert.equal(withWindow("?range=6h&from=1&to=2"), "range=6h");
});

test("SQL: relative windows keep ClickHouse now(), absolute ones are bounded by bound params", () => {
  const rel = parse();
  assert.equal(windowWhere(rel, "Timestamp"), "Timestamp >= toDateTime((toUnixTimestamp(now()) - {seconds:UInt32}))");
  assert.deepEqual(windowParams(rel), { seconds: 3600 });
  const abs = parse(String(NOW - 600), String(NOW));
  assert.equal(windowWhere(abs, "ts"), "ts >= toDateTime(({to:UInt32} - {seconds:UInt32})) AND ts < toDateTime({to:UInt32})");
  assert.match(windowWhere(abs, "ts", true), /^ts >= toDateTime\(intDiv\(\(\{to:UInt32\} - \{seconds:UInt32\}\), \{step:UInt32\}\) \* \{step:UInt32\}\)/);
  assert.equal(fillSql(abs), "WITH FILL FROM intDiv(({to:UInt32} - {seconds:UInt32}), {step:UInt32}) * {step:UInt32} TO {to:UInt32} STEP {step:UInt32}");
  assert.deepEqual(windowParams(abs), { seconds: 600, to: NOW });
});

test("windowStep: the range's step when relative, ~60 buckets when absolute, whole minutes past one", () => {
  assert.equal(windowStep(parse(), 120), 120);
  const span = (s: number) => parseWindow(String(NOW - s), String(NOW), 3600, { max: 604800, oldest: 90 * 86400 }, NOW);
  assert.equal(windowStep(span(600), 60), 10);
  assert.equal(windowStep(span(1800), 60), 30);
  assert.equal(windowStep(span(7200), 60), 120);
  assert.equal(windowStep(span(5000), 60), 120); // 84 s -> 2 min
  assert.equal(windowStep(span(600), 60, 60), 60); // rollup
});

test("clipWindow: raw-only parts keep the part inside retention", () => {
  const big = { max: 604800, oldest: 90 * 86400 };
  assert.equal(clipWindow(parseWindow(undefined, undefined, 604800, big, NOW), 259200).seconds, 259200);
  const old = parseWindow(String(NOW - 5 * 86400), String(NOW - 4 * 86400), 3600, big, NOW);
  assert.equal(clipWindow(old, 259200).seconds, 0);
  const across = parseWindow(String(NOW - 4 * 86400), String(NOW - 2 * 86400), 3600, big, NOW);
  assert.deepEqual([clipWindow(across, 259200).from, clipWindow(across, 259200).seconds], [NOW - 259200, 86400]);
});

test("zoomWindow: pixels to unix seconds, either drag direction, tiny drags ignored", () => {
  // 1000 px over 10:00..11:00 (3600 s): 250..500 px -> 10:15..10:30.
  const t0 = 1_796_000_400;
  assert.deepEqual(zoomWindow(250, 500, 1000, t0, t0 + 3600), { from: t0 + 900, to: t0 + 1800 });
  assert.deepEqual(zoomWindow(500, 250, 1000, t0, t0 + 3600), { from: t0 + 900, to: t0 + 1800 });
  assert.deepEqual(zoomWindow(-50, 2000, 1000, t0, t0 + 3600), { from: t0, to: t0 + 3600 }); // clamped to the plot
  assert.equal(zoomWindow(100, 109, 1000, t0, t0 + 3600), null);
  assert.deepEqual(zoomWindow(0, 11, 1000, t0, t0 + 3600), { from: t0, to: t0 + 60 }); // widened to a minute
  assert.equal(zoomWindow(0, 500, 0, t0, t0 + 3600), null);
});

test("windowStart: ClickHouse's now minus the span when relative, from when absolute", () => {
  assert.equal(windowStart(parse(), NOW + 5), NOW + 5 - 3600);
  assert.equal(windowStart(parse(String(NOW - 600), String(NOW)), NOW + 5), NOW - 600);
});
