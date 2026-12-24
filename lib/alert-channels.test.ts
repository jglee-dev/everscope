import { test } from "node:test";
import assert from "node:assert/strict";
import { channelUrl, decryptUrl, encryptUrl, parseChannelForm } from "./alert-channels.ts";

const A = "a".repeat(32);
const URL_ = "https://hooks.example.com/services/T0/B0/token";

test("channel URLs: encrypted with a fresh IV, readable only with the same secret, tampering detected", () => {
  const stored = encryptUrl(URL_, A);
  assert.equal(decryptUrl(stored, A), URL_);
  assert.ok(!Buffer.from(stored, "base64url").toString("latin1").includes("hooks"));
  assert.notEqual(stored, encryptUrl(URL_, A));
  assert.equal(decryptUrl(stored, "b".repeat(32)), undefined);
  const b = Buffer.from(stored, "base64url");
  b[b.length - 1] ^= 1;
  assert.equal(decryptUrl(b.toString("base64url"), A), undefined);
  for (const bad of ["", "x", "!!"]) assert.equal(decryptUrl(bad, A), undefined);
});

test("channelUrl: https only; http to localhost only outside production; no credentials", () => {
  assert.ok(channelUrl(URL_, true));
  assert.ok(channelUrl("http://127.0.0.1:9/x", false));
  for (const bad of ["http://127.0.0.1:9/x", "http://localhost/x", "http://example.com/x", "https://u:p@example.com/x", "file:///etc/passwd", "", undefined]) assert.equal(channelUrl(bad, true), undefined, String(bad));
});

test("parseChannelForm validates; an empty URL is only for editing", () => {
  const form = (o: Record<string, unknown> = {}) => new Map<string, unknown>(Object.entries({ name: " Ops ", type: "slack", url: URL_, ...o }));
  const parse = (o?: Record<string, unknown>, editing = false) => parseChannelForm(form(o), editing, true);
  const ok = parse();
  assert.ok(ok.ok && ok.value.name === "Ops" && ok.value.type === "slack" && ok.value.url?.href === URL_);
  const error = (r: ReturnType<typeof parse>) => (r.ok ? undefined : r.error);
  assert.equal(error(parse({ url: "" })), "url");
  assert.deepEqual(parse({ url: "" }, true), { ok: true, value: { name: "Ops", type: "slack" } });
  assert.equal(error(parse({ url: "http://localhost/x" }, true)), "url");
  assert.equal(error(parse({ url: `https://x.test/${"a".repeat(2000)}` })), "url");
  assert.equal(error(parse({ name: "" })), "name");
  assert.equal(error(parse({ name: "x".repeat(101) })), "name");
  assert.equal(error(parse({ type: "email" })), "type");
  assert.equal(error(parse({ type: {} })), "type");
});
