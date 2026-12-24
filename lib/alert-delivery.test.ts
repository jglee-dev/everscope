import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { buildMessage, SAMPLE_ALERT, send, type Message } from "./alerts.ts";
import { createDelivery, MAX_ATTEMPTS, MAX_QUEUE, type Target } from "./alert-delivery.ts";

const msg = (key: string): Message => buildMessage({ ...SAMPLE_ALERT, key }, { locale: "en", baseUrl: "http://x" });
const good: Target = { id: "good", type: "slack" };
const bad: Target = { id: "bad", type: "slack" };

/** A delivery whose channels in `down` fail; `got` = keys delivered per channel, in order. */
function setup() {
  const down = new Set(["bad"]);
  const got: Record<string, string[]> = { good: [], bad: [] };
  const deliver = createDelivery(async (t, m) => {
    if (down.has(t.id)) throw new Error("webhook answered 500");
    got[t.id].push(m.key);
  });
  return { down, got, deliver };
}

test("a failing channel is retried alone and in order; the healthy one gets each alert once", async () => {
  const { down, got, deliver } = setup();
  assert.deepEqual(await deliver([good, bad], [msg("firing")]), [{ id: "good", error: "", lost: 0 }, { id: "bad", error: "webhook answered 500", lost: 0 }]);
  await deliver([good, bad], [msg("resolved")]);
  down.clear();
  assert.deepEqual(await deliver([good, bad], []), [{ id: "bad", error: "", lost: 0 }], "nothing pending: no result for the healthy one");
  assert.deepEqual(got, { good: ["firing", "resolved"], bad: ["firing", "resolved"] });
});

test("a disabled or deleted channel loses its pending alerts", async () => {
  const { down, got, deliver } = setup();
  await deliver([bad], [msg("a")]);
  await deliver([], []);
  down.clear();
  await deliver([bad], [msg("b")]);
  assert.deepEqual(got.bad, ["b"]);
});

test("retries and queue are bounded", async () => {
  const { down, got, deliver } = setup();
  await deliver([bad], [msg("a"), msg("b")]);
  for (let i = 2; i < MAX_ATTEMPTS; i++) assert.equal((await deliver([bad], []))[0].lost, 0);
  assert.equal((await deliver([bad], []))[0].lost, 1, "a given up");
  const [r] = await deliver([bad], Array.from({ length: MAX_QUEUE }, (_, i) => msg(String(i))));
  assert.equal(r.lost, 1, "b pushed out");
  down.clear();
  await deliver([bad], []);
  assert.equal(got.bad.length, MAX_QUEUE);
  assert.equal(got.bad[0], "0");
  const [ok] = await deliver([good], Array.from({ length: MAX_QUEUE + 5 }, (_, i) => msg(String(i))));
  assert.deepEqual([ok.lost, got.good.length], [0, MAX_QUEUE + 5], "a working channel loses nothing");
});

test("send: 2xx only, redirects not followed, errors without the URL", async () => {
  const hits: string[] = [];
  const server = createServer((req, res) => {
    hits.push(req.url!);
    const status = Number(req.url!.split("/")[1]);
    res.writeHead(status, status === 302 ? { location: "/200/elsewhere" } : {}).end("body");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  const to = (path: string) => send(new URL(`http://127.0.0.1:${port}/${path}`), {});
  try {
    assert.equal(await to("202/secret"), 202);
    await assert.rejects(to("500/secret"), { message: "webhook answered 500" });
    await assert.rejects(to("302/secret"), { message: "webhook answered 302" });
    assert.deepEqual(hits, ["/202/secret", "/500/secret", "/302/secret"]);
  } finally {
    server.close();
  }
  // Any code: a pooled connection the closing server drops reports UND_ERR_SOCKET instead of ECONNREFUSED.
  await assert.rejects(to("202/secret"), { message: /^webhook request failed: TypeError \([A-Z_]+\)$/ });
});
