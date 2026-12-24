// Alerts: rule evaluation -> transitions, the channel-neutral message, the Teams card and sending (other channels: ./alert-formats.ts).
// Pure apart from send(); no next/* imports so node:test and scripts/send-test-alert.ts can load it.
import { CRITICAL, type Thresholds } from "../app/[lang]/_dashboard/instances.ts";
import { INSTANCE_STALE_SEC } from "./scope.ts";
import * as dict from "../i18n/alerts.ts";
import type { sloBurns } from "./slo.ts";
import { errorState } from "./errors.ts";
import type { ResolvedGroup } from "./error-status.ts";
import { describe, ruleText, weeksNote, type Anomaly, type ServiceBaseline } from "./anomaly.ts";

export type Rule = "service_critical" | "instance_down" | "slo_burn" | "error_regressed" | "anomaly";
export type ServiceRow = { service: string; n: number; e: number; p95: number };
/** `ago` = seconds since its last data, `since` = seconds since its first data in the 15-minute window. */
export type InstanceRow = { service: string; instance: string; ago: number; since: number };
/** One SLO with its 1h / 5m burn rates and 5m request count (lib/slo.ts sloBurns). */
export type SloRow = ReturnType<typeof sloBurns>[number];
/** Latest recorded state per key; `age` = seconds since that row (from ClickHouse's clock). */
export type Latest = {
  key: string; rule: Rule; service: string; instance: string; state: "firing" | "resolved"; age: number;
  /** Summary of its last FIRING row (error_regressed: `type=<type> last=<s>s`). */
  fired?: string;
};

export type Alert = {
  key: string;
  rule: Rule;
  state: "firing" | "resolved";
  service: string;
  instance: string;
  /** Current measurements, when there are any. */
  n?: number;
  errorPct?: number;
  p95?: number;
  /** instance_down: seconds since its last data; error_regressed: seconds since the latest occurrence. */
  ago?: number;
  /** RESOLVED only: seconds since it fired. */
  lasted?: number;
  /** service_critical: the thresholds used for this service (shown on the card). */
  limits?: Thresholds;
  /** slo_burn: the SLO and its burn rates now. */
  slo?: { id: string; name: string; target: number; burn1h: number; burn5m: number };
  /** error_regressed: the latest error type of the group (its id is in the key). */
  errorType?: string;
  /** anomaly: what deviates from the usual now (empty when resolving), and the weeks back the baseline came from. */
  anomalies?: Anomaly[];
  weeks?: number[];
};

/** Below this many transactions in 5 minutes the error rate / p95 is too noisy to page anyone (or to call it recovered). */
export const MIN_SAMPLE = 20;
// slo_burn: multi-window fast burn (Google SRE workbook, "page" tier): 1h and 5m burn rates both >= 14.4.
// 14.4 x 1h = 2% of a 30-day budget; the 5m window makes the alert resolve soon after the burn stops.
export const FAST_BURN = 14.4;
export const fastBurn = (burn1h: number, burn5m: number) => burn1h >= FAST_BURN && burn5m >= FAST_BURN;
/** A new instance that started up to this long before the old one went quiet still counts as its replacement (rolling deploys). */
const REPLACE_SLACK_SEC = 120;

/** Per-service rule settings (alerts settings page); services without a row use DEFAULT_RULES. `mutedUntil` = unix seconds, 0 = not muted. */
export type RuleSettings = {
  errorPct: number; p95: number; minSample: number; serviceCritical: boolean; instanceDown: boolean; errorRegressed: boolean; anomaly: boolean; mutedUntil: number;
};
export const DEFAULT_RULES: RuleSettings = {
  ...CRITICAL, minSample: MIN_SAMPLE, serviceCritical: true, instanceDown: true, errorRegressed: true, anomaly: true, mutedUntil: 0,
};

/** Whether a rule sends alerts for a service now (`now` = unix seconds). */
export function ruleState(c: RuleSettings, rule: Rule, now: number): "muted" | "off" | "active" {
  if (c.mutedUntil > now) return "muted";
  // slo_burn has no switch of its own: it follows the service mute only.
  const on = { service_critical: c.serviceCritical, instance_down: c.instanceDown, error_regressed: c.errorRegressed, anomaly: c.anomaly, slo_burn: true }[rule];
  return on ? "active" : "off";
}

/** "1h 5m" / "3m 2s" / "4s" in the given strings (Teams card and the alerts page). */
export function formatDuration(sec: number, t: { hour: string; min: string; sec: string }): string {
  const s = Math.max(0, Math.round(sec));
  if (s >= 3600) return t.hour.replace("{h}", String(Math.floor(s / 3600))).replace("{m}", String(Math.floor(s / 60) % 60));
  return s >= 60 ? t.min.replace("{m}", String(Math.floor(s / 60))).replace("{s}", String(s % 60)) : t.sec.replace("{s}", String(s));
}

const keyOf = (rule: Rule, service: string, instance = "") => `${rule}|${service}|${instance}`;
/** The SLO id of a slo_burn key or the group id of an error_regressed key (keyOf(rule, service, id)). */
export const keyIdOf = (key: string) => key.split("|").at(-1) ?? "";

/**
 * Alerts to send this tick: FIRING for keys failing now that are not already firing,
 * RESOLVED for keys still firing that no longer fail. `instances` = everything seen in the last 15 minutes.
 * `settings` = per-service overrides, `now` = unix seconds (for mutes).
 * `slos` = every SLO with its burn rates; undefined when they could not be read (open slo_burn alerts are then left alone).
 * `errors` = every resolved error group with its latest occurrence; undefined when unreadable (open error_regressed alerts are then left alone).
 * `baselines` = every service's last 15 minutes vs usual (lib/anomaly.ts); undefined when unreadable (open anomaly alerts are then left alone).
 * `pending` = services that had anomalies in the previous evaluation: an anomaly alert fires only on the second one in a row.
 */
export function evaluate(
  services: ServiceRow[],
  instances: InstanceRow[],
  latest: Latest[],
  settings = new Map<string, RuleSettings>(),
  now = Date.now() / 1000,
  slos?: SloRow[],
  errors?: ResolvedGroup[],
  baselines?: ServiceBaseline[],
  pending = new Set<string>(),
): Alert[] {
  const cfg = (service: string) => settings.get(service) ?? DEFAULT_RULES;
  const active = (rule: Rule, service: string) => ruleState(cfg(service), rule, now) === "active";
  const failing = new Map<string, Alert>();
  const current = new Map<string, Partial<Alert>>();
  for (const s of services) {
    const c = cfg(s.service);
    const errorPct = s.n ? (s.e * 100) / s.n : 0;
    const limits = { errorPct: c.errorPct, p95: c.p95 };
    const a: Alert = { key: keyOf("service_critical", s.service), rule: "service_critical", state: "firing", service: s.service, instance: "", n: s.n, errorPct, p95: s.p95, limits };
    current.set(a.key, a);
    if (s.n >= c.minSample && (errorPct >= c.errorPct || s.p95 >= c.p95)) failing.set(a.key, a);
  }
  for (const i of instances) {
    const a: Alert = { key: keyOf("instance_down", i.service, i.instance), rule: "instance_down", state: "firing", service: i.service, instance: i.instance, ago: i.ago };
    current.set(a.key, a);
    // Restarts and deploys come back under a new instance id: a live sibling that started around when this one went quiet.
    const replaced = instances.some((j) => j.service === i.service && j.instance !== i.instance && j.ago <= INSTANCE_STALE_SEC && j.since <= i.ago + REPLACE_SLACK_SEC);
    if (i.ago > INSTANCE_STALE_SEC && !replaced) failing.set(a.key, a);
  }
  for (const s of slos ?? []) {
    const slo = { id: s.id, name: s.name, target: s.target, burn1h: s.burn1h, burn5m: s.burn5m };
    const a: Alert = { key: keyOf("slo_burn", s.service, s.id), rule: "slo_burn", state: "firing", service: s.service, instance: "", n: s.calls5m, slo };
    current.set(a.key, a);
    if (s.calls5m >= cfg(s.service).minSample && fastBurn(s.burn1h, s.burn5m)) failing.set(a.key, a);
  }

  // Groups no longer resolved (reopened, ignored) have no row here, so an open alert for them resolves.
  for (const g of errors ?? []) {
    const a: Alert = { key: keyOf("error_regressed", g.service, g.id), rule: "error_regressed", state: "firing", service: g.service, instance: "", ago: g.ago, errorType: g.type };
    current.set(a.key, a);
    if (errorState(g.status, g.resolvedAt, g.last) === "regressed") failing.set(a.key, a);
  }

  for (const b of baselines ?? []) {
    const a: Alert = { key: keyOf("anomaly", b.service), rule: "anomaly", state: "firing", service: b.service, instance: "", anomalies: b.anomalies, weeks: b.weeks };
    current.set(a.key, a);
    if (b.anomalies.length) failing.set(a.key, a);
  }

  // A muted or disabled rule sends nothing either way: no new FIRING, and an open alert is neither resolved
  // (nothing says it recovered) nor re-sent; it stays open and resolves normally once the rule is active again.
  const firing = new Map(latest.filter((l) => l.state === "firing").map((l) => [l.key, l]));
  // Anomalies flap around their limits: a new one waits for a second evaluation in a row (an open one stays open meanwhile).
  const out = [...failing.values()].filter((a) => !firing.has(a.key) && active(a.rule, a.service) && (a.rule !== "anomaly" || pending.has(a.service)));
  for (const l of firing.values()) {
    if (failing.has(l.key) || !active(l.rule, l.service)) continue;
    const cur = current.get(l.key);
    // Too little or no traffic is not a recovery (an outage often cuts traffic): keep it open.
    if (l.rule === "service_critical" && (cur?.n ?? 0) < cfg(l.service).minSample) continue;
    // SLOs unreadable this tick: unknown, keep open. A deleted SLO (no current row) resolves; a quiet one stays open.
    if (l.rule === "slo_burn" && (!slos || (cur && (cur.n ?? 0) < cfg(l.service).minSample))) continue;
    if (l.rule === "error_regressed" && !errors) continue;
    if (l.rule === "anomaly" && !baselines) continue;
    const { key, rule, service, instance } = l;
    // A reopened or ignored group has no current row: keep the type from the FIRING summary so the card says which error.
    const errorType = rule === "error_regressed" && !cur ? /^type=(.+) last=/.exec(l.fired ?? "")?.[1] : undefined;
    out.push({ ...cur, ...(errorType && errorType !== "-" && { errorType }), key, rule, service, instance, state: "resolved", lasted: l.age });
  }
  return out;
}

export type CardOptions = { locale: "ko" | "en"; baseUrl: string; test?: boolean };

/** One alert, ready for any channel's formatter. `title` and the names are untrusted (telemetry); facts and notes are ours. */
export type Message = {
  state: Alert["state"]; rule: Rule; service: string; instance: string; key: string;
  /** Colour: firing / closed (tracking stopped, maybe no recovery) / recovered. */
  severity: "critical" | "warning" | "good";
  title: string;
  facts: [string, string][];
  notes: { text: string; subtle?: boolean }[];
  link: { title: string; url: string };
  /** When the state change was detected (ISO 8601): a retried delivery arrives later. */
  time: string;
  test: boolean;
};

export function buildMessage(a: Alert, { locale, baseUrl, test = false }: CardOptions): Message {
  const t = dict[locale];
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const dur = (sec: number) => formatDuration(sec, t);

  const firing = a.state === "firing";
  // An instance that resolved without reporting again (aged out or replaced) is not a recovery.
  const closed = !firing && a.rule === "instance_down" && (a.ago === undefined || a.ago > INSTANCE_STALE_SEC);
  const label = firing ? t.firing : closed ? t.closed : t.resolved;
  const title = `${test ? `[${t.test}] ` : ""}[${label}] ${t.rules[a.rule]}: ${a.service}${a.instance ? ` / ${a.instance}` : ""}${a.slo ? ` / ${a.slo.name}` : ""}${a.errorType ? ` / ${a.errorType}` : ""}`;
  // Service and instance names come from telemetry, so they appear only in the title, a TextRun (plain text, no markdown).
  const facts: [string, string][] = [];
  if (a.rule === "service_critical") {
    if (a.n !== undefined) {
      facts.push([t.errorRate, `${num.format(a.errorPct ?? 0)}%`], [t.p95, `${num.format(a.p95 ?? 0)} ms`], [t.transactions, num.format(a.n)]);
    }
    const lim = a.limits ?? CRITICAL;
    facts.push([t.condition, t.criticalRule.replace("{e}", String(lim.errorPct)).replace("{p}", String(lim.p95))], [t.window, t.last5m]);
  } else if (a.rule === "slo_burn") {
    if (a.slo) facts.push([t.burn1h, `${num.format(a.slo.burn1h)}×`], [t.burn5m, `${num.format(a.slo.burn5m)}×`], [t.target, `${a.slo.target}%`]);
    facts.push([t.condition, t.burnRule.replace("{r}", String(FAST_BURN))]);
  } else if (a.rule === "anomaly") {
    for (const x of a.anomalies ?? []) {
      const { label, values } = describe(x, locale);
      facts.push([label, values]);
    }
    if (a.anomalies?.length && a.weeks?.length) facts.push([t.baseline, weeksNote(a.weeks, locale)]);
    facts.push([t.condition, ruleText(t.anomalyRule)], [t.window, t.last15m]);
  } else if (a.rule === "error_regressed") {
    if (a.ago !== undefined) facts.push([t.lastOccurrence, t.ago.replace("{d}", dur(a.ago))]);
    facts.push([t.condition, t.regressedRule]);
  } else {
    facts.push([t.lastData, a.ago === undefined ? t.noData : t.ago.replace("{d}", dur(a.ago))], [t.condition, t.staleRule.replace("{s}", String(INSTANCE_STALE_SEC))]);
  }
  if (a.lasted !== undefined) facts.push([t.lasted, dur(a.lasted)]);

  const path =
    a.rule === "slo_burn" ? `slo/${encodeURIComponent(keyIdOf(a.key))}`
    : a.rule === "error_regressed" ? `errors/${encodeURIComponent(keyIdOf(a.key))}`
    : `services/${encodeURIComponent(a.service)}`;
  const url = new URL(`${baseUrl.replace(/\/+$/, "")}/${locale}/${path}`);
  if (a.instance) url.searchParams.set("instance", a.instance);

  const notes: Message["notes"] = [];
  if (closed) notes.push({ text: t.closedNote });
  if (test) notes.push({ text: t.testNote, subtle: true });
  return {
    state: a.state, rule: a.rule, service: a.service, instance: a.instance, key: a.key,
    severity: firing ? "critical" : closed ? "warning" : "good",
    title, facts, notes, link: { title: t.open, url: url.toString() }, time: new Date().toISOString(), test,
  };
}

const TEAMS_COLOR = { critical: "Attention", warning: "Warning", good: "Good" } as const;

export function teamsCard(m: Message) {
  const body: object[] = [
    { type: "RichTextBlock", inlines: [{ type: "TextRun", text: m.title, weight: "Bolder", size: "Medium", color: TEAMS_COLOR[m.severity] }] },
    { type: "FactSet", facts: m.facts.map(([title, value]) => ({ title, value })) },
    ...m.notes.map((n) => ({ type: "TextBlock", text: n.text, wrap: true, ...(n.subtle && { isSubtle: true }) })),
  ];

  // Message envelope accepted by both Teams Workflows webhooks and legacy Office 365 connectors.
  return {
    type: "message",
    attachments: [
      {
        contentType: "application/vnd.microsoft.card.adaptive",
        content: {
          $schema: "http://adaptivecards.io/schemas/adaptive-card.json",
          type: "AdaptiveCard",
          version: "1.4",
          body,
          actions: [{ type: "Action.OpenUrl", title: m.link.title, url: m.link.url }],
        },
      },
    ],
  };
}

export const buildCard = (a: Alert, opts: CardOptions) => teamsCard(buildMessage(a, opts));

/** The made-up alert behind test messages (`pnpm alerts:test` and the channels page); send it with `test: true`. */
export const SAMPLE_ALERT: Alert = {
  key: "test", rule: "service_critical", state: "firing", service: "sample-api", instance: "sample-api-1", n: 1234, errorPct: 7.5, p95: 2450,
};

const DEFAULT_BASE_URL = "http://localhost:3000";
/** Message options from ALERT_LOCALE and EVERSCOPE_URL; an unusable URL falls back to the default instead of stopping alerts. */
export function envOptions(): CardOptions {
  let baseUrl = process.env.EVERSCOPE_URL?.trim() || DEFAULT_BASE_URL;
  if (!["http:", "https:"].includes(URL.parse(baseUrl)?.protocol ?? "")) {
    console.error(`[alerts] EVERSCOPE_URL must be an http(s) URL such as https://apm.example.com; alert links use ${DEFAULT_BASE_URL}`);
    baseUrl = DEFAULT_BASE_URL;
  }
  return { locale: alertLocale(process.env.ALERT_LOCALE), baseUrl };
}

/** The webhook URL if usable: https, or http only to localhost for local testing. */
export function webhookUrl(raw: string | undefined): URL | undefined {
  try {
    const u = new URL(raw ?? "");
    if (u.protocol === "https:" || (u.protocol === "http:" && ["localhost", "127.0.0.1"].includes(u.hostname))) return u;
  } catch {}
  return undefined;
}

/** POST a payload as JSON; throws on anything but 2xx (redirects included, they are not followed). Errors never include the URL (it is a secret). */
export async function send(url: URL, payload: object): Promise<number> {
  let res: Response;
  try {
    res = await fetch(url, {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload), redirect: "manual", signal: AbortSignal.timeout(10_000),
    });
  } catch (err) {
    const cause = (err as { cause?: { code?: string } }).cause?.code;
    throw new Error(`webhook request failed: ${(err as Error).name}${cause ? ` (${cause})` : ""}`);
  }
  await res.body?.cancel().catch(() => {}); // never read: frees the connection
  if (!res.ok) throw new Error(`webhook answered ${res.status}`);
  return res.status;
}

export const alertLocale = (v: string | undefined): "ko" | "en" => (v === "en" ? "en" : "ko");
