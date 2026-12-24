import { test } from "node:test";
import assert from "node:assert/strict";
import { buildMessage, SAMPLE_ALERT, type Alert } from "./alerts.ts";
import { discordPayload, payload, slackPayload, webhookPayload } from "./alert-formats.ts";

const opts = { locale: "en", baseUrl: "https://apm.example.com" } as const;
const message = (over: Partial<Alert> = {}, test = false) => buildMessage({ ...SAMPLE_ALERT, ...over }, { ...opts, test });
const EVIL = "<!channel> <@U1> <https://evil.test|x> & **b** @everyone <@&9> [a](https://evil.test) `c`\n# h";

test("slack: blocks, text fallback, link; control characters escaped", () => {
  const p = slackPayload(message({}, true));
  assert.equal(p.text, "[TEST] [FIRING] Service critical: sample-api / sample-api-1");
  const s = JSON.stringify(p);
  assert.ok(s.includes("*Error rate*\\n7.5%") && s.includes("Test message from everscope"));
  assert.ok(s.includes("<https://apm.example.com/en/services/sample-api?instance=sample-api-1|Open in everscope>"));

  const evil = slackPayload(message({ service: EVIL }));
  const header = (evil.blocks[0] as { text: { type: string; text: string } }).text;
  for (const text of [evil.text, header.text]) assert.ok(!/[<>\n]/.test(text) && text.includes("&lt;!channel&gt;"), text);
  assert.equal(header.type, "plain_text");
  // The only "<" left are our own link and date.
  assert.equal(JSON.stringify(evil).split("<").length - 1, 2);
});

test("discord: embed with colour, no mentions, markdown neutralised", () => {
  const p = discordPayload(message());
  assert.deepEqual(p.allowed_mentions, { parse: [] });
  assert.equal(p.embeds[0].color, 0xdc2626);
  assert.equal(discordPayload(message({ state: "resolved" })).embeds[0].color, 0x16a34a);
  assert.equal(p.embeds[0].url, "https://apm.example.com/en/services/sample-api?instance=sample-api-1");

  const title = discordPayload(message({ service: EVIL })).embeds[0].title;
  assert.ok(!/@everyone|\n|https:/.test(title), title);
  assert.ok(!/(?<!\\)[*_~`|<>[\]()]/.test(title), title);
});

test("webhook: stable JSON with raw values", () => {
  const m = message({ service: EVIL });
  const p = webhookPayload(m);
  assert.deepEqual(Object.keys(p), ["version", "test", "state", "rule", "service", "instance", "key", "title", "facts", "url", "time"]);
  assert.equal(p.version, 1);
  assert.equal(p.service, EVIL);
  assert.deepEqual(p.facts[0], { title: "Error rate", value: "7.5%" });
  assert.equal(new Date(p.time).toISOString(), p.time);
});

test("limits hold for absurdly long names, without cutting an escape or a character in half", () => {
  const m = message({ service: "<&😀*".repeat(3000) });
  const s = slackPayload(m);
  const header = (s.blocks[0] as { text: { text: string } }).text.text;
  assert.ok(header.length <= 150 && header.endsWith("…"));
  assert.ok(!/&(?!amp;|lt;|gt;)/.test(header), header);
  assert.ok(!JSON.stringify(s).includes("Open in everscope"), "an over-long link is left out");
  const [e] = discordPayload(m).embeds;
  assert.ok(e.title.length <= 256 && e.title.isWellFormed() && !("url" in e));
  const many = { ...m, facts: Array.from({ length: 40 }, (): [string, string] => ["k".repeat(5000), "v".repeat(5000)]), notes: [{ text: "n".repeat(5000) }] };
  const [big] = discordPayload(many).embeds;
  assert.ok(big.title.length + big.description!.length + big.fields.reduce((n, f) => n + f.name.length + f.value.length, 0) <= 6000);
  const fields = (slackPayload(many).blocks[1] as { fields: { text: string }[] }).fields;
  assert.ok(fields.length <= 10 && fields.every((f) => f.text.length <= 2000));
});

test("payload picks the formatter by type", () => {
  const m = message();
  assert.ok("attachments" in payload("teams", m) && "blocks" in payload("slack", m) && "embeds" in payload("discord", m) && "version" in payload("webhook", m));
});
