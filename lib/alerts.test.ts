import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCard, evaluate, webhookUrl, type Latest } from "./alerts.ts";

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
