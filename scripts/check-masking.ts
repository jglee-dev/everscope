// Runs the real collector image with otel/masking.yaml and checks what it would store: pnpm test:masking (needs Docker).
// Both collector configs run as deployed; only the exporter is swapped for a file. Every value here is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const root = join(import.meta.dirname, "..");
const M = "****";
// Put together here so secret scanners do not flag this file.
const JWT = ["eyJmYWtlIjoidGVzdCJ9", "eyJzdWIiOiJmYWtlIn0", "ZmFrZS1zaWduYXR1cmU"].join(".");
const PEM = (end: string) => `-----BEGIN ${"PRIVATE"} KEY-----\nZmFrZQ==\nZmFrZQ==${end}`;

/** [text, what must be stored]. Each runs as attribute, span name, status message, exception, log body and so on. */
const MASK: [string, string][] = [
  // URLs and connection strings
  ["https://api.example.com/cb?code=fake123&state=ok&access_token=fake-a#top", `https://api.example.com/cb?code=${M}&state=ok&access_token=${M}`],
  ["GET /files?X-Amz-Signature=fakesig&key=fakekey&page=2", `GET /files?X-Amz-Signature=${M}&key=${M}&page=2`],
  ["/login?next=%2Fcb%3Ftoken%3Dfake-a", `/login?next=%2Fcb%3Ftoken%3D${M}`],
  ["postgres://app:fake-pw@db.example.com:5432/shop", `postgres://${M}@db.example.com:5432/shop`],
  ["redis://:fake@pw@cache:6379/0", `redis://${M}@cache:6379/0`],
  ["jdbc:mysql://db:3306/shop?user=app&password=fake-pw&useSSL=true", `jdbc:mysql://db:3306/shop?user=app&password=${M}&useSSL=true`],
  ["jdbc:oracle:thin:app/fake-pw@//db:1521/shop", `jdbc:oracle:thin:${M}@//db:1521/shop`],
  ["app:fake-pw@tcp(db:3306)/shop", `${M}@tcp(db:3306)/shop`],
  ["Server=db;User Id=app;Password=fake-pw;Encrypt=true", `Server=db;User Id=app;Password=${M};Encrypt=true`],
  // Credentials in text
  ["sent Bearer fake-token-value ok", `sent Bearer ${M} ok`],
  ["sent Basic ZmFrZTpmYWtl ok", `sent Basic ${M} ok`],
  ["Authorization=Bearer%20fake-token-1", `Authorization=${M}`],
  ["authorization: Basic abcdefgh, host: a", `authorization: ${M}, host: a`],
  ["{Cookie=[a=1; sid=fake], Host=[a]}", `{Cookie=[${M}], Host=[a]}`],
  ['Set-Cookie: sid="fake sid"; Path=/\nHost: a', `Set-Cookie: ${M}\nHost: a`],
  ['Authorization: Digest username="kim", response="fake"\nHost: a', `Authorization: ${M}\nHost: a`],
  [`bad token ${JWT} rejected`, `bad token ${M} rejected`],
  ["login password=fake,pw! failed", `login password=${M} failed`],
  ["password: fake", `password: ${M}`],
  ["token: fake-token-value", `token: ${M}`],
  ['{"id":1,"password":"fa\\"ke, pw","accessToken":"fake","n":2}', `{"id":1,"password":"${M}","accessToken":"${M}","n":2}`],
  ['{"body":"{\\"password\\":\\"fake pw\\",\\"id\\":7}"}', `{"body":"{\\"password\\":\\"${M}\\",\\"id\\":7}"}`],
  ['{"password":1234,"id":5}', `{"password":${M},"id":5}`],
  ["{'client_secret': 'fake'}", `{'client_secret': '${M}'}`],
  ["-Ddb.password=fake -Xmx1g", `-Ddb.password=${M} -Xmx1g`],
  [`key ${PEM("\n-----END PRIVATE KEY-----")} end`, `key ${M} end`],
  [`private_key=${PEM("")}`, `private_key=${M}`],
  // Personal data
  ["mail to kim.fake+a@mail.example.com failed", `mail to ${M} failed`],
  ["/users/kim%40example.com/orders", `/users/${M}/orders`],
  ["연락처 010-0000-1234로 전송", `연락처 ${M}로 전송`],
  ["phones 01000001234,010 0000 1234,+82-10-0000-1234", `phones ${M},${M},${M}`],
  ["주민번호 900101-1000000 확인", `주민번호 ${M} 확인`],
  ["card 4000-0000-0000-0000 / 5000 0000 0000 0000 / 3400-000000-00000", `card ${M} / ${M} / ${M}`],
];

/** Ordinary data that must come out unchanged. */
const KEEP = [
  "4bf92f3577b34da6a3ce929d0e0e4736",
  "0102030405060708",
  "01012345-0101-4234-8234-010123456789",
  "2026-12-24T01:02:03.010123456Z",
  "2026-12-24 01:02:03,010 INFO",
  "1782345678901",
  "elapsed 0.01012345678",
  "order 1234567890123456 ORD-010-1234-5678 2026-1224-0001-0002",
  "v1.4.0-rc.1 10.0.0.12:8080 192.168.100.200",
  "kotlin-api-7c9d8f6b5-x2x4z",
  "GET /orders/{id}",
  "http://kotlin-api-1:8080/orders/92?page=2&sort=code",
  "java.lang.IllegalStateException: random failure\n\tat sample.TokenFilter.password(TokenFilter.kt:34)\n\tat java.base@21.0.1/java.lang.Thread.run(Thread.java:1583)\n\tat com.a.Secret$Key.<init>(Secret.java:8)",
  "Error: x\n    at login (/app/node_modules/.pnpm/express@5.3.0/node_modules/express/lib/token.js:10:5)\n    at a (file:///app/@scope/b.mjs:1:2)",
  "org.hibernate:hibernate-core@6.4.4.Final com.a.Order@1a2b3c4d",
  "SELECT id FROM users WHERE password = ? AND token = $1 AND session_id = :sid",
  "basic authentication failed, bearer authentication required",
  "unexpected token: where near line 1",
  '{"input_tokens":120,"max_tokens":4096,"key":"order-1","code":500}',
  "code=500 key=order-1",
  "connect ECONNREFUSED 10.0.0.5:8080",
];

/** Attributes masked (or not) by key. */
const SECRET_KEYS = [
  "http.request.header.authorization", "http.response.header.set-cookie", "http.request.header.x_api_key", "http.request.header.X-Auth-Token",
  "Proxy-Authorization", "db.password", "DB_PASSWD", "pwd", "client_secret", "accessToken", "aws.access_key", "private_key", "session.id", "JSESSIONID",
  "db.query.parameter.0",
];
const PLAIN_KEYS = ["gen_ai.usage.input_tokens", "token_count", "http.request.header.content_type", "messaging.kafka.message.key", "k8s.secret.name", "code.function", "db.user"];

const s = (key: string, stringValue: string) => ({ key, value: { stringValue } });
const texts = [...MASK, ...KEEP.map((k): [string, string] => [k, k])];
const byKey = [
  ...SECRET_KEYS.map((k) => s(k, "plain")),
  ...PLAIN_KEYS.map((k) => s(k, "plain")),
  { key: "user.password", value: { arrayValue: { values: [{ stringValue: "plain" }] } } },
  { key: "http.response.status_code", value: { intValue: "200" } },
  { key: "argv", value: { arrayValue: { values: [{ stringValue: "--password=fake" }, { stringValue: "-v" }] } } },
  { key: "nested", value: { kvlistValue: { values: [s("password", "plain"), s("id", "7")] } } },
];
const attributes = [...texts.map(([v], i) => s(`c${i}`, v)), ...byKey];
// Looks like an email address and a secret name, but the app filters by it.
const ids = [s("service.name", "token=shop"), s("service.instance.id", "kim@host.example.com"), s("service.version", "1.4.0")];
const resource = { attributes: [...ids, ...attributes] };
const scope = { name: "lib", attributes };
/** More resources in the same request: each must keep its own ids, and get none it did not send. */
const others = [
  [s("service.name", "svc-b"), s("service.instance.id", "b-1@host.example.com"), s("service.version", "2.0.0")],
  [s("service.name", "svc-c")],
  [s("host.name", "d")],
].map((attrs) => ({ attributes: attrs }));

const NS = "1782345678901000000";
const traceId = "4bf92f3577b34da6a3ce929d0e0e4736";
const sql = "SELECT * FROM users WHERE name = 'Fake O''Kim' AND memo = 'it\\'s' AND n = 7";
const maskedSql = `SELECT * FROM users WHERE name = '${M}' AND memo = '${M}' AND n = 7`;
/** Statements that do not start with a plain verb, or carry a password without "=" or ":". */
const SQL: [string, string][] = [
  [sql, maskedSql],
  ["ALTER USER kim IDENTIFIED BY 'fake-pw'", `ALTER USER kim IDENTIFIED BY '${M}'`],
  ["CREATE ROLE kim WITH LOGIN PASSWORD 'fake-pw'", `CREATE ROLE kim WITH LOGIN PASSWORD '${M}'`],
  ["/* c */ SELECT 1 FROM u WHERE name='Fake'", `/* c */ SELECT 1 FROM u WHERE name='${M}'`],
  ["-- x\n(SELECT 1 FROM u WHERE name='Fake')", `-- x\n(SELECT 1 FROM u WHERE name='${M}')`],
];
const span = (i: number, name: string, message: string, attrs: object[]) => ({
  traceId, spanId: (i + 1).toString(16).padStart(16, "0"), parentSpanId: "00f067aa0ba902b7", name, kind: 3, startTimeUnixNano: NS, endTimeUnixNano: NS,
  attributes: attrs, status: { code: 2, message },
  events: [{ timeUnixNano: NS, name: "exception", attributes: [s("exception.message", message), s("exception.stacktrace", message), ...attrs] }],
});
const log = (i: number, body: object, attrs: object[]) => ({ timeUnixNano: NS, traceId, spanId: (i + 1).toString(16).padStart(16, "0"), body, attributes: attrs });
const active = [s("trace_id", traceId), s("span_id", "00f067aa0ba902b7"), s("span_name", "GET /reports"), s("elapsed_ms", "3621"), s("stack", "a.B.c(App.kt:45)")];

const payloads = {
  traces: { resourceSpans: [{ resource, scopeSpans: [{ scope, spans: [
    ...texts.map(([v], i) => span(i, v, v, i ? [] : attributes)),
    ...SQL.map(([v], i) => span(900 + i, "SELECT shop", "", [s("db.system", "mysql"), s("db.statement", v), s("db.query.text", v), s("url.query", "code=fake&page=2")])),
  ] }] }, ...others.map((resource) => ({ resource, scopeSpans: [{ spans: [span(0, "GET /", "", [])] }] }))] },
  logs: { resourceLogs: [{ resource, scopeLogs: [{ scope, logRecords: [
    ...texts.map(([v], i) => log(i, { stringValue: v }, i ? [] : attributes)),
    log(900, { stringValue: "everscope.active" }, active),
    log(901, { kvlistValue: { values: [s("password", "plain"), s("mail", "kim@example.com"), s("id", "7")] } }, []),
  ] }] }, ...others.map((resource) => ({ resource, scopeLogs: [{ logRecords: [log(0, { stringValue: "ok" }, [])] }] }))] },
  metrics: { resourceMetrics: [{ resource, scopeMetrics: [{ scope, metrics: [
    { name: "jvm.memory.used", sum: { aggregationTemporality: 2, isMonotonic: false, dataPoints: [{ timeUnixNano: NS, asInt: "5", attributes, exemplars: [{ timeUnixNano: NS, asInt: "5", traceId, filteredAttributes: attributes }] }] } },
    { name: "http.duration", histogram: { aggregationTemporality: 2, dataPoints: [{ timeUnixNano: NS, count: "1", sum: 1, bucketCounts: ["1"], explicitBounds: [], attributes }] } },
  ] }] }, ...others.map((resource) => ({ resource, scopeMetrics: [{ metrics: [{ name: "up", gauge: { dataPoints: [{ timeUnixNano: NS, asInt: "1" }] } }] }] }))] },
};

type KV = { key: string; value: Record<string, unknown> };
const flat = (attrs: KV[] = []) => Object.fromEntries(attrs.map((a) => [a.key, Object.values(a.value)[0]]));
const wantAttributes = {
  ...Object.fromEntries(texts.map(([, want], i) => [`c${i}`, want])),
  ...Object.fromEntries(SECRET_KEYS.map((k) => [k, M])),
  ...Object.fromEntries(PLAIN_KEYS.map((k) => [k, "plain"])),
  "user.password": M,
  "http.response.status_code": "200",
  argv: `["--password=${M}","-v"]`,
  nested: `{"id":"7","password":"${M}"}`,
};
const wantResource = { ...wantAttributes, ...flat(ids) };

const docker = (...args: string[]) => execFileSync("docker", args, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
const imageOf = (compose: string) => /image: (otel\/\S+)/.exec(readFileSync(join(root, compose), "utf8"))![1];

/** Sends the payloads through one collector config and returns the exported OTLP JSON plus the collector's own log. */
async function collect(config: string, image: string) {
  const out = mkdtempSync(join(tmpdir(), "everscope-masking-"));
  const swap = "{exporters: {file: {path: /out/out.jsonl}}, service: {pipelines: {traces: {exporters: [file]}, metrics: {exporters: [file]}, logs: {exporters: [file]}}}}";
  const id = docker(
    "run", "-d", "--user", `${process.getuid!()}:${process.getgid!()}`, "-p", "127.0.0.1::4318", "-e", "OTLP_TOKEN=fake", "-e", "CLICKHOUSE_PASSWORD=fake",
    "-v", `${join(root, config)}:/etc/otelcol/config.yaml:ro`, "-v", `${join(root, "otel/masking.yaml")}:/etc/otelcol/masking.yaml:ro`, "-v", `${out}:/out`,
    image, "--config=/etc/otelcol/config.yaml", "--config=/etc/otelcol/masking.yaml", `--config=yaml:${swap}`,
  );
  const logs = () => execFileSync("sh", ["-c", `docker logs ${id} 2>&1`], { encoding: "utf8" });
  try {
    const url = `http://${docker("port", id, "4318/tcp").split("\n")[0]}`;
    const post = (signal: string, body: object) =>
      fetch(`${url}/v1/${signal}`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: "Bearer fake" }, body: JSON.stringify(body) });
    for (let i = 0; !(await post("traces", {}).then((r) => r.ok, () => false)); i++) {
      if (i > 60 || docker("inspect", "-f", "{{.State.Running}}", id) !== "true") throw new Error("collector did not start");
      await sleep(500);
    }
    for (const [signal, body] of Object.entries(payloads)) assert.equal((await post(signal, body)).status, 200, signal);
    // One line per signal; read before stopping, since the shared file exporter closes with the first pipeline.
    let lines: string[] = [];
    for (let i = 0; lines.length < 3; i++) {
      if (i > 60) throw new Error(`only ${lines.length} of 3 signals were exported`);
      await sleep(500);
      lines = readFileSync(join(out, "out.jsonl"), "utf8").split("\n").slice(0, -1);
    }
    const rows = lines.map((l) => JSON.parse(l));
    return { rows, errors: logs().split("\n").filter((l) => /\t(warn|error)\t/.test(l)) };
  } catch (cause) {
    // The container is removed below, and its log names the bad rule.
    throw new Error(`${config}: ${cause}\n${logs()}`, { cause });
  } finally {
    docker("rm", "-f", id);
    rmSync(out, { recursive: true, force: true });
  }
}

test("both stacks run the same collector image", () => {
  assert.equal(imageOf("docker-compose.yml"), imageOf("deploy/compose.yml"));
});

for (const config of ["otel/collector.yaml", "deploy/collector.yaml"]) {
  test(`${config} masks secrets and leaves the rest alone`, async (t) => {
    const { rows, errors } = await collect(config, imageOf("docker-compose.yml"));
    const pick = (key: string) => rows.flatMap((r) => r[key] ?? []);
    const [rs, rl, rm] = [pick("resourceSpans")[0], pick("resourceLogs")[0], pick("resourceMetrics")[0]];

    await t.test("no rule failed", () => assert.deepEqual(errors, []));
    await t.test("resource and scope attributes", () => {
      for (const r of [rs, rl, rm]) {
        assert.deepEqual(flat(r.resource.attributes), wantResource);
        assert.deepEqual(flat((r.scopeSpans ?? r.scopeLogs ?? r.scopeMetrics)[0].scope.attributes), wantAttributes);
      }
    });
    await t.test("every resource keeps its own ids", () => {
      for (const key of ["resourceSpans", "resourceLogs", "resourceMetrics"])
        assert.deepEqual(pick(key).slice(1).map((r) => flat(r.resource.attributes)), others.map((r) => flat(r.attributes)), key);
    });
    await t.test("spans", () => {
      const spans = rs.scopeSpans[0].spans;
      texts.forEach(([, want], i) => {
        const [sp, attrs] = [spans[i], i ? {} : wantAttributes];
        assert.deepEqual([sp.name, sp.status, sp.kind], [want, { message: want, code: 2 }, 3]);
        assert.deepEqual([sp.traceId, sp.spanId, sp.parentSpanId], [traceId, (i + 1).toString(16).padStart(16, "0"), "00f067aa0ba902b7"]);
        assert.deepEqual(flat(sp.attributes), attrs);
        assert.deepEqual(flat(sp.events[0].attributes), { "exception.message": want, "exception.stacktrace": want, ...attrs });
      });
      SQL.forEach(([, want], i) => {
        assert.deepEqual(flat(spans[texts.length + i].attributes), { "db.system": "mysql", "db.statement": want, "db.query.text": want, "url.query": `code=${M}&page=2` });
      });
    });
    await t.test("logs", () => {
      const logs = rl.scopeLogs[0].logRecords;
      texts.forEach(([, want], i) => {
        assert.equal(logs[i].body.stringValue, want);
        assert.equal(logs[i].traceId, traceId);
        assert.deepEqual(flat(logs[i].attributes), i ? {} : wantAttributes);
      });
      const [act, map] = logs.slice(-2);
      assert.deepEqual([act.body.stringValue, flat(act.attributes)], ["everscope.active", flat(active)]);
      assert.deepEqual(JSON.parse(map.body.stringValue), { password: M, mail: M, id: "7" });
    });
    await t.test("metrics", () => {
      const [sum, histogram] = rm.scopeMetrics[0].metrics;
      assert.deepEqual(flat(sum.sum.dataPoints[0].attributes), wantAttributes);
      const [exemplar] = sum.sum.dataPoints[0].exemplars;
      assert.deepEqual([exemplar.traceId, flat(exemplar.filteredAttributes)], [traceId, {}]);
      assert.deepEqual(flat(histogram.histogram.dataPoints[0].attributes), wantAttributes);
    });
  });
}
