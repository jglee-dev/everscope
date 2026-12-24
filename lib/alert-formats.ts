// Channel payloads built from one Message (lib/alerts.ts): Slack, Discord and the generic JSON webhook; Teams is teamsCard().
// Titles carry telemetry names (untrusted). No next/* or "@/" imports so node:test can load it.
import { teamsCard, type Message } from "./alerts.ts";

export const CHANNEL_TYPES = ["teams", "slack", "discord", "webhook"] as const;
export type ChannelType = (typeof CHANNEL_TYPES)[number];

/** Longer links (absurd service names) are left out: Discord takes 2048 characters, and a cut URL is a wrong one. */
const MAX_LINK = 2000;

/** One line of escaped text, at most `max` long; cuts between characters, never inside an escape. */
function fit(s: string, max: number, escape: (ch: string) => string): string {
  let out = "";
  for (const ch of s.replace(/[\s\p{Cc}]+/gu, " ")) {
    const e = escape(ch);
    if (out.length + e.length >= max) return `${out}…`;
    out += e;
  }
  return out;
}

const SLACK: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;" };
const slack = (s: string, max: number) => fit(s, max, (ch) => SLACK[ch] ?? ch);

/** Incoming webhook: Block Kit plus `text` for notifications. Limits: header 150, field 2000, 10 fields per section. */
export function slackPayload(m: Message) {
  const mrkdwn = (text: string) => ({ type: "mrkdwn", text, verbatim: true }); // verbatim: no auto-links or mentions
  const sec = Math.floor(Date.parse(m.time) / 1000);
  return {
    text: slack(m.title, 300),
    blocks: [
      { type: "header", text: { type: "plain_text", text: slack(m.title, 150), emoji: false } },
      { type: "section", fields: m.facts.slice(0, 10).map(([k, v]) => mrkdwn(`*${slack(k, 200)}*\n${slack(v, 1000)}`)) },
      ...m.notes.map((n) => ({ type: "context", elements: [mrkdwn(slack(n.text, 1000))] })),
      ...(m.link.url.length <= MAX_LINK ? [{ type: "section", text: mrkdwn(`<${slack(m.link.url, 2 * MAX_LINK)}|${slack(m.link.title, 100)}>`) }] : []),
      { type: "context", elements: [mrkdwn(`<!date^${sec}^{date_num} {time_secs}|${m.time}>`)] },
    ],
  };
}

const DISCORD_COLOR = { critical: 0xdc2626, warning: 0xd97706, good: 0x16a34a };
// Backslash works before any punctuation; ":" breaks auto-links, and a zero-width space after "@" breaks @everyone / @here.
const discord = (s: string, max: number) => fit(s, max, (ch) => (ch === "@" ? "@\u200b" : /[\\*_~`|<>[\]():#]/.test(ch) ? `\\${ch}` : ch));

/** Discord embed. Limits: title 256, field name 256 / value 1024, 25 fields, 6000 in total (the numbers below stay under it). */
export function discordPayload(m: Message) {
  return {
    allowed_mentions: { parse: [] },
    embeds: [
      {
        title: discord(m.title, 256),
        ...(m.link.url.length <= MAX_LINK && { url: m.link.url }),
        color: DISCORD_COLOR[m.severity],
        ...(m.notes.length && { description: discord(m.notes.map((n) => n.text).join(" "), 500) }),
        fields: m.facts.slice(0, 10).map(([k, v]) => ({ name: discord(k, 100), value: discord(v, 400), inline: true })),
        timestamp: m.time,
      },
    ],
  };
}

/** Generic webhook: a stable contract documented in docs/alert-channels.md; bump `version` on a breaking change. Values are raw. */
export function webhookPayload(m: Message) {
  return {
    version: 1,
    test: m.test,
    state: m.state,
    rule: m.rule,
    service: m.service,
    instance: m.instance,
    key: m.key,
    title: m.title,
    facts: m.facts.map(([title, value]) => ({ title, value })),
    url: m.link.url,
    time: m.time,
  };
}

const FORMAT: Record<ChannelType, (m: Message) => object> = { teams: teamsCard, slack: slackPayload, discord: discordPayload, webhook: webhookPayload };
export const payload = (type: ChannelType, m: Message) => FORMAT[type](m);
