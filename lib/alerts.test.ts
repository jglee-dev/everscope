import { test } from "node:test";
import assert from "node:assert/strict";
import type { ServiceBaseline } from "./anomaly.ts";
import { payload } from "./alert-formats.ts";
import type { Disk, Ingest } from "./health.ts";
import { buildCard, buildMessage, DEFAULT_RULES, envOptions, evaluate, formatDuration, ruleState, webhookUrl, type Latest } from "./alerts.ts";

const healthy = { service: "api", n: 100, e: 0, p95: 100 };
const live = { service: "api", instance: "api-1", ago: 5, since: 900 };
const header = (card: ReturnType<typeof buildCard>) => (card.attachments[0].content.body[0] as { inlines: { text: string; color: string }[] }).inlines[0];
const firing = (key: string, rule: Latest["rule"], instance = ""): Latest => ({ key, rule, service: "api", instance, state: "firing", age: 120 });

test("evaluate fires once for critical services with enough traffic", () => {
  assert.deepEqual(evaluate([healthy], [live], []), []);
  const [a] = evaluate([{ ...healthy, e: 5 }], [], []);
  assert.equal(a.key, "service_critical|api|");
  assert.equal(a.state, "firing");
  assert.equal(evaluate([{ ...healthy, p95: 2000 }], [], []).length, 1);
  assert.deepEqual(evaluate([{ service: "api", n: 10, e: 10, p95: 5000 }], [], []), [], "too few transactions");
  assert.deepEqual(evaluate([{ ...healthy, e: 5 }], [], [firing("service_critical|api|", "service_critical")]), [], "already firing");
});

test("evaluate keeps a service alert open while there is too little traffic to judge", () => {
  const prev = [firing("service_critical|api|", "service_critical")];
  assert.deepEqual(evaluate([], [], prev), [], "no spans at all");
  assert.deepEqual(evaluate([{ ...healthy, n: 5 }], [], prev), [], "below MIN_SAMPLE");
  assert.equal(evaluate([healthy], [], prev)[0].state, "resolved");
});

test("evaluate ignores an instance replaced by a new id (restart/deploy) but fires for a real outage", () => {
  const old = { ...live, ago: 90 };
  assert.deepEqual(evaluate([], [old, { ...live, instance: "api-new", since: 80 }], []), [], "new id started after the old went quiet");
  assert.deepEqual(evaluate([], [old, { ...live, instance: "api-new", since: 180 }], []), [], "rolling deploy: started a bit before");
  assert.equal(evaluate([], [old, { ...live, instance: "api-2", since: 900 }], []).length, 1, "long-running sibling is not a replacement");
  assert.equal(evaluate([], [old, { ...live, instance: "api-new", ago: 70, since: 80 }], []).length, 2, "replacement is itself down");
});

test("evaluate fires for stale instances and resolves when they report again or age out", () => {
  const [down] = evaluate([], [{ ...live, ago: 61 }], []);
  assert.equal(down.key, "instance_down|api|api-1");
  const prev = [firing("instance_down|api|api-1", "instance_down", "api-1")];
  assert.deepEqual(evaluate([], [{ ...live, ago: 61 }], prev), []);
  const [back] = evaluate([], [live], prev);
  assert.equal(back.state, "resolved");
  assert.equal(back.lasted, 120);
  assert.equal(back.ago, 5);
  assert.equal(evaluate([], [], prev)[0].state, "resolved");
  assert.deepEqual(evaluate([], [live], [{ ...prev[0], state: "resolved" }]), []);
});

test("evaluate uses per-service thresholds and min sample, and puts them on the card", () => {
  const rules = new Map([["api", { ...DEFAULT_RULES, errorPct: 1, p95: 500, minSample: 200 }]]);
  assert.deepEqual(evaluate([{ ...healthy, e: 2 }], [], [], rules, 0), [], "below the service's min sample");
  const [a] = evaluate([{ ...healthy, n: 200, e: 2 }], [], [], rules, 0);
  assert.deepEqual(a.limits, { errorPct: 1, p95: 500 });
  assert.equal(evaluate([{ ...healthy, n: 200, p95: 500 }], [], [], rules, 0).length, 1, "p95 at the threshold");
  assert.deepEqual(evaluate([{ ...healthy, e: 5 }], [], [], new Map([["other", { ...DEFAULT_RULES, errorPct: 50 }]]), 0).length, 1, "other services keep defaults");
  const card = buildCard(a, { locale: "en", baseUrl: "http://x" });
  assert.ok(JSON.stringify(card).includes("Error rate ≥ 1% or p95 ≥ 500 ms"));
  // Resolving needs the service's own min sample too.
  const prev = [firing("service_critical|api|", "service_critical")];
  assert.deepEqual(evaluate([{ ...healthy, n: 100 }], [], prev, rules, 0), []);
  assert.equal(evaluate([{ ...healthy, n: 200 }], [], prev, rules, 0)[0].state, "resolved");
});

test("evaluate sends nothing for a muted or disabled rule and keeps an open alert open until it is active again", () => {
  const bad = [{ ...healthy, e: 5 }];
  const down = [{ ...live, ago: 61 }];
  const muted = new Map([["api", { ...DEFAULT_RULES, mutedUntil: 1000 }]]);
  assert.deepEqual(evaluate(bad, down, [], muted, 999), [], "muted: no new alerts");
  assert.equal(evaluate(bad, down, [], muted, 1000).length, 2, "mute over");
  const off = new Map([["api", { ...DEFAULT_RULES, serviceCritical: false }]]);
  assert.deepEqual(evaluate(bad, down, [], off, 0).map((a) => a.rule), ["instance_down"], "only the disabled rule is silenced");
  // Recovered while muted/disabled: no RESOLVED yet (stays open), sent once the rule is active again.
  const prev = [firing("service_critical|api|", "service_critical")];
  assert.deepEqual(evaluate([healthy], [], prev, muted, 999), []);
  assert.deepEqual(evaluate([healthy], [], prev, off, 0), []);
  assert.equal(evaluate([healthy], [], prev, muted, 1000)[0].state, "resolved");
  // Still failing after the mute: already firing, so no second FIRING.
  assert.deepEqual(evaluate(bad, [], prev, muted, 1000), []);
});

test("ruleState: mute wins over the per-rule switch", () => {
  const c = { ...DEFAULT_RULES, instanceDown: false, mutedUntil: 1000 };
  assert.equal(ruleState(c, "service_critical", 999), "muted");
  assert.equal(ruleState(c, "service_critical", 1000), "active");
  assert.equal(ruleState(c, "instance_down", 1000), "off");
});

test("evaluate fires slo_burn on a fast burn in both windows and resolves when it drops", () => {
  const slo = { id: "0123456789abcdef", name: "Checkout", service: "api", target: 99.9, burn1h: 20, burn5m: 15, calls5m: 500 };
  const [a] = evaluate([], [], [], undefined, 0, [slo]);
  assert.equal(a.key, "slo_burn|api|0123456789abcdef");
  assert.equal(a.rule, "slo_burn");
  assert.equal(a.slo?.name, "Checkout");
  assert.deepEqual(evaluate([], [], [], undefined, 0, [{ ...slo, burn5m: 10 }]), [], "the 5m window has recovered");
  assert.deepEqual(evaluate([], [], [], undefined, 0, [{ ...slo, calls5m: 10 }]), [], "below min sample");
  assert.deepEqual(evaluate([], [], [], new Map([["api", { ...DEFAULT_RULES, mutedUntil: 10 }]]), 0, [slo]), [], "follows the service mute");
  assert.deepEqual(evaluate([], [], [], new Map([["api", { ...DEFAULT_RULES, serviceCritical: false, instanceDown: false }]]), 0, [slo]).length, 1, "no switch of its own");

  const prev = [firing("slo_burn|api|0123456789abcdef", "slo_burn")];
  assert.deepEqual(evaluate([], [], prev, undefined, 0, [slo]), [], "already firing");
  const [r] = evaluate([], [], prev, undefined, 0, [{ ...slo, burn1h: 3, burn5m: 0 }]);
  assert.equal(r.state, "resolved");
  assert.deepEqual(evaluate([], [], prev, undefined, 0, [{ ...slo, burn1h: 0, burn5m: 0, calls5m: 0 }]), [], "no traffic is not a recovery");
  assert.deepEqual(evaluate([], [], prev, undefined, 0, undefined), [], "SLOs unreadable: left open");
  assert.equal(evaluate([], [], prev, undefined, 0, [])[0].state, "resolved", "SLO deleted");

  const card = buildCard(a, { locale: "en", baseUrl: "https://apm.example.com" });
  assert.equal(header(card).text, "[FIRING] SLO fast burn: api / Checkout");
  assert.ok(JSON.stringify(card).includes("1h and 5m burn rate both ≥ 14.4×"));
  assert.equal(card.attachments[0].content.actions[0].url, "https://apm.example.com/en/slo/0123456789abcdef");
});

test("evaluate fires error_regressed once per resolved group seen again, and resolves when re-resolved, reopened or ignored", () => {
  const g = { id: "b6809a66b16f2373", service: "api", status: "resolved" as const, resolvedAt: 1000, last: 2000, type: "IllegalStateException", ago: 30 };
  const [a] = evaluate([], [], [], undefined, 0, undefined, [g]);
  assert.equal(a.key, "error_regressed|api|b6809a66b16f2373");
  assert.equal(a.state, "firing");
  assert.deepEqual(evaluate([], [], [], undefined, 0, undefined, [{ ...g, last: 900 }]), [], "nothing after the resolve");
  assert.deepEqual(evaluate([], [], [], undefined, 0, undefined, [{ ...g, last: 0 }]), [], "no occurrence in raw retention");
  assert.deepEqual(evaluate([], [], [], new Map([["api", { ...DEFAULT_RULES, errorRegressed: false }]]), 0, undefined, [g]), [], "rule off");
  assert.deepEqual(evaluate([], [], [], new Map([["api", { ...DEFAULT_RULES, mutedUntil: 10 }]]), 0, undefined, [g]), [], "muted");

  const prev = [firing("error_regressed|api|b6809a66b16f2373", "error_regressed")];
  assert.deepEqual(evaluate([], [], prev, undefined, 0, undefined, [g]), [], "already firing");
  assert.equal(evaluate([], [], prev, undefined, 0, undefined, [{ ...g, resolvedAt: 3000 }])[0].state, "resolved", "resolved again");
  assert.equal(evaluate([], [], prev, undefined, 0, undefined, [])[0].state, "resolved", "reopened or ignored: no longer listed");
  const [gone] = evaluate([], [], [{ ...prev[0], fired: "type=IllegalStateException last=30s" }], undefined, 0, undefined, []);
  assert.equal(header(buildCard(gone, { locale: "ko", baseUrl: "http://x" })).text, "[해소] 에러 재발: api / IllegalStateException", "type kept from the FIRING summary");
  assert.deepEqual(evaluate([], [], prev, undefined, 0, undefined, undefined), [], "unreadable: left open");

  const card = buildCard(a, { locale: "ko", baseUrl: "https://apm.example.com" });
  assert.equal(header(card).text, "[발생] 에러 재발: api / IllegalStateException");
  assert.ok(JSON.stringify(card).includes("해결됨으로 표시한 뒤 다시 발생"));
  assert.equal(card.attachments[0].content.actions[0].url, "https://apm.example.com/ko/errors/b6809a66b16f2373");
  assert.equal(header(buildCard(a, { locale: "en", baseUrl: "http://x" })).text, "[FIRING] Error regressed: api / IllegalStateException");
});

test("evaluate fires anomaly on the second evaluation in a row, one alert per service, and resolves when none is left", () => {
  const base = { calls: 900, cpm: 60, errPct: 0.5, p95: 120 };
  const b: ServiceBaseline = { service: "api", current: { calls: 900, cpm: 60, errPct: 0.5, p95: 400 }, baseline: base, weeks: [1, 2], anomalies: [{ kind: "latency", cur: 400, base: 120 }] };
  const ok = { ...b, current: base, anomalies: [] };
  const run = (latest: Latest[], rows = [b], pending = new Set<string>(), rules?: Map<string, typeof DEFAULT_RULES>) =>
    evaluate([], [], latest, rules, 0, undefined, undefined, rows, pending);
  assert.deepEqual(run([]), [], "first time: pending only");
  const [a] = run([], [b], new Set(["api"]));
  assert.equal(a.key, "anomaly|api|");
  assert.equal(a.state, "firing");
  assert.deepEqual(run([], [b], new Set(["other"])), [], "another service was pending");
  assert.deepEqual(run([], [b], new Set(["api"]), new Map([["api", { ...DEFAULT_RULES, anomaly: false }]])), [], "rule off");
  assert.deepEqual(run([], [b], new Set(["api"]), new Map([["api", { ...DEFAULT_RULES, mutedUntil: 10 }]])), [], "muted");

  const prev = [firing("anomaly|api|", "anomaly")];
  assert.deepEqual(run(prev, [b]), [], "open: stays open without a pending mark (restart)");
  assert.equal(run(prev, [ok])[0].state, "resolved");
  assert.equal(run(prev, [{ ...ok, baseline: undefined, weeks: [] }])[0].state, "resolved", "no baseline any more");
  assert.deepEqual(evaluate([], [], prev, undefined, 0, undefined, undefined, undefined), [], "unreadable: left open");

  const card = JSON.stringify(buildCard(a, { locale: "ko", baseUrl: "https://apm.example.com" }));
  assert.equal(header(buildCard(a, { locale: "ko", baseUrl: "http://x" })).text, "[발생] 평소 대비 이상: api");
  assert.ok(card.includes("응답 시간 (p95)") && card.includes("현재 400 ms, 평소 120 ms") && card.includes("1·2주 전") && card.includes("최근 15분"));
  assert.ok(card.includes("https://apm.example.com/ko/services/api"));
  assert.equal(header(buildCard(a, { locale: "en", baseUrl: "http://x" })).text, "[FIRING] Anomaly vs usual: api");
});

test("formatDuration", () => {
  const t = { hour: "{h}h {m}m", min: "{m}m {s}s", sec: "{s}s" };
  assert.deepEqual([formatDuration(-1, t), formatDuration(59.6, t), formatDuration(125, t), formatDuration(3725, t)], ["0s", "1m 0s", "2m 5s", "1h 2m"]);
});

test("buildCard builds a Teams message with a colored header and a link to the service", () => {
  const card = buildCard(
    { key: "k", rule: "instance_down", state: "resolved", service: "my api", instance: "a/1", ago: 3, lasted: 125 },
    { locale: "en", baseUrl: "https://apm.example.com/" },
  );
  assert.equal(card.type, "message");
  const { content } = card.attachments[0];
  assert.equal(card.attachments[0].contentType, "application/vnd.microsoft.card.adaptive");
  assert.equal(content.version, "1.4");
  assert.equal(header(card).color, "Good");
  assert.equal(header(card).text, "[RESOLVED] Instance not reporting: my api / a/1");
  assert.deepEqual((content.body[1] as { facts: { value: string }[] }).facts.map((f) => f.value), ["3s ago", "No data for over 60s", "2m 5s"]);
  assert.equal(content.actions[0].url, "https://apm.example.com/en/services/my%20api?instance=a%2F1");

  const test = buildCard({ key: "k", rule: "service_critical", state: "firing", service: "s", instance: "", n: 50, errorPct: 6, p95: 300 }, { locale: "ko", baseUrl: "http://x", test: true });
  assert.equal(header(test).text, "[테스트] [발생] 서비스 위험: s");
  assert.ok((test.attachments[0].content.body[1] as { facts: { value: string }[] }).facts.some((f) => f.value === "에러율 ≥ 5% 또는 p95 ≥ 2000ms"));

  // Telemetry-controlled names never reach a markdown-rendered field.
  const evil = buildCard({ key: "k", rule: "instance_down", state: "firing", service: "[a](http://x)", instance: "**b**", ago: 61 }, { locale: "en", baseUrl: "http://x" });
  assert.equal(header(evil).text, "[FIRING] Instance not reporting: [a](http://x) / **b**");
  assert.ok(!JSON.stringify(evil.attachments[0].content.body.slice(1)).includes("http://x"));

  // Aged out (or replaced) is not a recovery; long durations roll up to hours.
  const gone = buildCard({ key: "k", rule: "instance_down", state: "resolved", service: "s", instance: "i", lasted: 3 * 3600 + 125 }, { locale: "ko", baseUrl: "http://x" });
  assert.equal(header(gone).text, "[추적 종료] 인스턴스 응답 없음: s / i");
  assert.equal(header(gone).color, "Warning");
  assert.ok(JSON.stringify(gone).includes("3시간 2분"));
});

test("webhookUrl allows https, and http only to localhost", () => {
  assert.ok(webhookUrl("https://prod.example.com/workflows/x"));
  assert.ok(webhookUrl("http://127.0.0.1:9999/hook"));
  assert.ok(webhookUrl("http://localhost/hook"));
  assert.equal(webhookUrl("http://example.com/hook"), undefined);
  assert.equal(webhookUrl("not a url"), undefined);
  assert.equal(webhookUrl(undefined), undefined);
});

test("envOptions: trims EVERSCOPE_URL and falls back when it is unusable", (t) => {
  t.mock.method(console, "error", () => {});
  const before = process.env.EVERSCOPE_URL;
  t.after(() => {
    if (before === undefined) delete process.env.EVERSCOPE_URL;
    else process.env.EVERSCOPE_URL = before;
  });
  for (const [raw, want] of [
    ["apm.example.com", "http://localhost:3000"],
    ["ftp://x", "http://localhost:3000"],
    [" ", "http://localhost:3000"],
    ["https://apm.example.com", "https://apm.example.com"],
    [" https://apm.example.com ", "https://apm.example.com"],
  ]) {
    process.env.EVERSCOPE_URL = raw;
    assert.equal(envOptions().baseUrl, want, raw);
  }
});

// --- System-wide rules (telemetry arrival, disks) ---

const ingest = (ago: number | undefined, o: Partial<Ingest> = {}): Ingest => ({ ago, minutes: ago !== undefined && ago < 300 ? 5 : 0, uptime: 86400, ever: true, signals: [], ...o });
const sys = (system: { ingest?: Ingest; disks?: Disk[] }, latest: Latest[] = [], instances: Parameters<typeof evaluate>[1] = [], errors?: Parameters<typeof evaluate>[6], baselines?: ServiceBaseline[], pending?: Set<string>) =>
  evaluate([], instances, latest, undefined, 0, undefined, errors, baselines, pending, system).map((a) => `${a.state} ${a.key}`);
const stoppedNow: Latest = { ...firing("ingest_stopped||", "ingest_stopped"), service: "" };

test("ingest_stopped: fires once after 5 minutes, not at startup, without data ever, or long after it was given up", () => {
  assert.deepEqual(sys({ ingest: ingest(299) }), []);
  assert.deepEqual(sys({ ingest: ingest(300) }), ["firing ingest_stopped||"]);
  assert.deepEqual(sys({ ingest: ingest(300) }, [stoppedNow]), [], "already firing");
  assert.deepEqual(sys({ ingest: ingest(400, { uptime: 200 }) }), [], "ClickHouse was off meanwhile");
  assert.deepEqual(sys({ ingest: ingest(undefined, { ever: false }) }), [], "never any data");
  assert.deepEqual(sys({ ingest: ingest(3601) }), [], "stopped long before");
  assert.deepEqual(sys({}), [], "unreadable");
});

test("ingest_stopped: stays open through a long outage and stray batches, resolves on sustained data", () => {
  assert.deepEqual(sys({ ingest: ingest(20 * 86400) }, [stoppedNow]), [], "past the lookback");
  assert.deepEqual(sys({ ingest: ingest(undefined) }, [stoppedNow]), [], "raw data expired");
  assert.deepEqual(sys({}, [stoppedNow]), [], "unreadable");
  assert.deepEqual(sys({ ingest: ingest(5, { minutes: 1 }) }, [stoppedNow]), [], "one batch only");
  assert.deepEqual(sys({ ingest: ingest(5, { minutes: 2 }) }, [stoppedNow]), ["resolved ingest_stopped||"]);
});

test("ingest_stopped: missing data neither raises nor resolves instance_down", () => {
  const all = (ago: number) => [{ ...live, ago }, { ...live, instance: "api-2", ago: ago - 9 }];
  assert.deepEqual(sys({ ingest: ingest(55) }, [], all(62)), [], "everything quiet together: wait");
  assert.deepEqual(sys({ ingest: ingest(300) }, [], all(310)), ["firing ingest_stopped||"], "one alert, not one per instance");
  assert.deepEqual(sys({ ingest: ingest(5) }, [stoppedNow], all(400)), ["resolved ingest_stopped||"], "still suppressed on the tick that resolves it");
  assert.deepEqual(sys({ ingest: ingest(5) }, [], [{ ...live, ago: 62 }, { ...live, instance: "api-2" }]), ["firing instance_down|api|api-1"], "others report: a real one");
  assert.deepEqual(sys({ ingest: ingest(58) }, [], [{ ...live, ago: 62 }]), ["firing instance_down|api|api-1"], "the only instance is not held back");
  const redeployed = [{ ...live, ago: 90, since: 610 }, { ...live, instance: "api-0", ago: 600 }];
  assert.ok(sys({ ingest: ingest(89) }, [], redeployed).includes("firing instance_down|api|api-1"), "an id retired earlier does not hold it back");
  assert.deepEqual(sys({ ingest: ingest(62) }, [], [{ ...live, ago: 62 }, { ...live, instance: "api-2", ago: 122 }]), ["firing instance_down|api|api-2"], "a metric interval apart: the newer one waits");

  const down = firing("instance_down|api|api-1", "instance_down", "api-1");
  assert.deepEqual(sys({ ingest: ingest(1000) }, [stoppedNow, down]), [], "aged out for lack of data: stays open");
  assert.deepEqual(sys({ ingest: ingest(1000, { uptime: 60 }) }, [down]), [], "also while ClickHouse has just started");
  assert.deepEqual(sys({ ingest: ingest(5) }, [{ ...stoppedNow, state: "resolved" }, down]), ["resolved instance_down|api|api-1"], "data is back, the instance is not: closed as before");
  assert.deepEqual(sys({ ingest: ingest(5, { minutes: 1 }) }, [stoppedNow, down], [live]), ["resolved instance_down|api|api-1"], "it reports again");
});

test("ingest_stopped: the draining 5-minute windows neither raise nor resolve service_critical and slo_burn", () => {
  const slo = { id: "0123456789abcdef", name: "Checkout", service: "api", target: 99.9, burn1h: 20, burn5m: 15, calls5m: 500 };
  const run = (ago: number, bad: boolean, latest: Latest[] = [], slos = [bad ? slo : { ...slo, burn5m: 0 }]) =>
    evaluate([{ ...healthy, e: bad ? 9 : 0 }], [], latest, undefined, 0, slos, undefined, undefined, undefined, { ingest: ingest(ago) }).map((a) => `${a.state} ${a.rule}`);
  const open = [firing("service_critical|api|", "service_critical"), firing("slo_burn|api|0123456789abcdef", "slo_burn")];
  assert.deepEqual(run(60, true), ["firing service_critical", "firing slo_burn"]);
  assert.deepEqual(run(61, true), []);
  assert.deepEqual(run(60, false, open), ["resolved service_critical", "resolved slo_burn"]);
  assert.deepEqual(run(61, false, open), []);
  assert.deepEqual(run(61, false, open, []), ["resolved slo_burn"], "deleted SLO");
});

test("ingest_stopped: no traffic-drop anomalies from the gap, no anomaly or regressed error resolved by it", () => {
  const m = { calls: 0, cpm: 0, errPct: 0, p95: 0 };
  const b = (kind?: "drop" | "latency"): ServiceBaseline[] => [{ service: "api", current: m, baseline: m, weeks: [1], anomalies: kind ? [{ kind, cur: 0, base: 60 }] : [] }];
  const pending = new Set(["api"]);
  const back: Latest = { ...stoppedNow, state: "resolved", age: 899 };
  assert.deepEqual(sys({ ingest: ingest(500) }, [stoppedNow], [], undefined, b("drop"), pending), []);
  assert.deepEqual(sys({ ingest: ingest(5) }, [back], [], undefined, b("drop"), pending), [], "the window still contains the gap");
  assert.deepEqual(sys({ ingest: ingest(5) }, [{ ...back, age: 900 }], [], undefined, b("drop"), pending), ["firing anomaly|api|"]);
  assert.deepEqual(sys({ ingest: ingest(5) }, [back], [], undefined, b("latency"), pending), ["firing anomaly|api|"]);
  const open = firing("anomaly|api|", "anomaly");
  assert.deepEqual(sys({ ingest: ingest(500) }, [stoppedNow, open], [], undefined, b()), []);
  assert.deepEqual(sys({ ingest: ingest(5) }, [open], [], undefined, b()), ["resolved anomaly|api|"]);

  const g = { id: "b6809a66b16f2373", service: "api", status: "resolved" as const, resolvedAt: 1000, last: 0, type: "", ago: 0 };
  const regressed = firing(`error_regressed|api|${g.id}`, "error_regressed");
  assert.deepEqual(sys({ ingest: ingest(undefined) }, [stoppedNow, regressed], [], [g]), [], "its occurrence expired");
  assert.deepEqual(sys({ ingest: ingest(500) }, [stoppedNow, regressed], [], []), [`resolved ${regressed.key}`], "reopened or ignored by a user");
});

test("disk_low: worst disk, absolute floor, hysteresis", () => {
  const disk = (freePct: number, total = 100e9): Disk => ({ name: "default", free: (freePct / 100) * total, total });
  const low: Latest = { ...firing("disk_low||", "disk_low"), service: "" };
  assert.deepEqual(sys({ disks: [disk(10.1)] }), []);
  assert.deepEqual(sys({ disks: [disk(50), disk(9.9)] }), ["firing disk_low||"]);
  assert.deepEqual(sys({ disks: [disk(20, 20e9)] }), ["firing disk_low||"], "4 GB left");
  const [two] = evaluate([], [], [], undefined, 0, undefined, undefined, undefined, undefined, { disks: [{ ...disk(11, 1000e9), name: "big" }, { ...disk(20, 20e9), name: "small" }] });
  assert.equal(two.disk?.name, "small", "names the disk under the floor, not the one with the lowest share");
  for (const pct of [9, 11, 11.9]) assert.deepEqual(sys({ disks: [disk(pct)] }, [low]), [], `${pct}%: stays open`);
  assert.deepEqual(sys({ disks: [disk(12)] }, [low]), ["resolved disk_low||"]);
  assert.deepEqual(sys({}, [low]), [], "unreadable");
  assert.deepEqual(sys({ disks: [] }, [low]), [], "no disk listed");
});

test("system-wide messages: no service in the title, linked to the status page, in every format", () => {
  const [a] = evaluate([], [], [], undefined, 0, undefined, undefined, undefined, undefined, { ingest: ingest(330) });
  const m = buildMessage(a, { locale: "ko", baseUrl: "https://apm.example.com" });
  assert.equal(m.title, "[발생] 데이터 수신 중단");
  assert.equal(m.link.url, "https://apm.example.com/ko/settings/status");
  assert.deepEqual(m.facts, [["마지막 데이터", "5분 30초 전"], ["기준", "모든 서비스에서 5분 이상 데이터가 들어오지 않음"]]);
  const json = payload("webhook", m) as { service: string; instance: string; key: string };
  assert.deepEqual([json.service, json.instance, json.key], ["", "", "ingest_stopped||"]);
  for (const type of ["teams", "slack", "discord"] as const) assert.ok(JSON.stringify(payload(type, m)).includes("데이터 수신 중단"), type);

  const [d] = evaluate([], [], [], undefined, 0, undefined, undefined, undefined, undefined, { disks: [{ name: "default", free: 4.2e9, total: 100e9 }] });
  const low = buildMessage(d, { locale: "en", baseUrl: "http://x" });
  assert.equal(low.title, "[FIRING] Low disk space");
  assert.deepEqual(low.facts, [["Free disk space", "4.2 GB / 100 GB (4.2%)"], ["Condition", "Free space under 10% or 5 GB"]]);
});
