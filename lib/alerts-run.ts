// In-process alert scheduler (Node runtime only; started from instrumentation.ts when TEAMS_WEBHOOK_URL is set).
// shortcut: with several app replicas each one evaluates and sends, so alerts repeat per replica;
// move evaluation to a single scheduler (cron job or leader election) when scaling out.
import { exec, query } from "@/lib/clickhouse";
import { INSTANCE_COL } from "@/lib/scope";
import { alertLocale, buildCard, evaluate, send, webhookUrl, type CardOptions, type InstanceRow, type Latest, type ServiceRow } from "@/lib/alerts";
import { ensureAlertTables, loadRuleRows, toSettings } from "@/lib/alert-rules";
import { ensureSloTable, loadSlos, SLO_LIMIT, sloBurns, statsSql, type SloStats } from "@/lib/slo";
import { ensureErrorStatusTable, loadResolvedGroups } from "@/lib/error-status";
import { anomalySql, detect, type AnomalyRow } from "@/lib/anomaly";

// Same window as the dashboard: last 5 minutes, ending 10 s ago so late spans don't skew it.
const SERVICES = `
SELECT ServiceName AS service, count() AS n, countIf(StatusCode = 'Error') AS e, quantile(0.95)(Duration) / 1e6 AS p95
FROM otel_traces
WHERE Timestamp >= now() - 310 AND Timestamp < now() - 10 AND SpanKind = 'Server'
GROUP BY service`;

// Instances seen in the last 15 minutes from any signal; older ones are gone (restarts get new ids).
const INSTANCES = `
SELECT ServiceName AS service, inst AS instance, dateDiff('second', max(t1), now()) AS ago, dateDiff('second', min(t0), now()) AS since
FROM (
  SELECT ServiceName, ${INSTANCE_COL} AS inst, min(Timestamp) AS t0, max(Timestamp) AS t1 FROM otel_traces
  WHERE Timestamp >= now() - INTERVAL 15 MINUTE GROUP BY ServiceName, inst
  UNION ALL
  SELECT ServiceName, ${INSTANCE_COL}, min(Timestamp), max(Timestamp) FROM otel_logs
  WHERE Timestamp >= now() - INTERVAL 15 MINUTE GROUP BY ServiceName, ${INSTANCE_COL}
  UNION ALL
  SELECT ServiceName, ${INSTANCE_COL}, min(TimeUnix), max(TimeUnix) FROM otel_metrics_gauge
  WHERE TimeUnix >= now() - INTERVAL 15 MINUTE GROUP BY ServiceName, ${INSTANCE_COL}
)
WHERE service != '' AND instance != ''
GROUP BY service, instance`;

const LATEST = `
SELECT key, argMax(rule, ts) AS rule, argMax(service, ts) AS service, argMax(instance, ts) AS instance,
  argMax(state, ts) AS state, dateDiff('second', max(ts), now64(3)) AS age, argMaxIf(summary, ts, state = 'firing') AS fired
FROM everscope_alerts
WHERE ts >= now() - INTERVAL 30 DAY -- the whole TTL, as the history page: alerts open longer (muted, rule off) must still resolve
GROUP BY key`;

const INSERT = `
INSERT INTO everscope_alerts (ts, key, rule, service, instance, state, summary)
SELECT now64(3), {key:String}, {rule:String}, {service:String}, {instance:String}, {state:String}, {summary:String}`;

const message = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 300);

/** Every SLO's 1h / 5m burn rates (one rollup query bounded to the last hour); undefined if unreadable, so the other rules still run. */
async function sloRows() {
  try {
    await ensureSloTable();
    const s = statsSql(3600);
    const [slos, stats] = await Promise.all([loadSlos(), query<SloStats>(s.sql, s.params)]);
    // shortcut: loadSlos stops at SLO_LIMIT, and a missing SLO would read as deleted (RESOLVED); page beyond it if ever needed.
    if (slos.length >= SLO_LIMIT) throw new Error(`${SLO_LIMIT}+ SLOs, more than one read covers`);
    return sloBurns(slos, stats);
  } catch (err) {
    console.error(`[alerts] SLO burn rates not read: ${message(err)}`);
    return undefined;
  }
}

/** Resolved error groups with their latest occurrence; undefined if unreadable, so the other rules still run. */
async function resolvedGroups() {
  try {
    await ensureErrorStatusTable();
    return await loadResolvedGroups();
  } catch (err) {
    console.error(`[alerts] error groups not read: ${message(err)}`);
    return undefined;
  }
}

const ANOMALY_WINDOW = 900; // the card says "last 15 minutes"

/** Every service's last 15 minutes vs the same time 1-3 weeks ago; undefined if unreadable, so the other rules still run. */
async function baselineRows() {
  try {
    const s = anomalySql({ seconds: ANOMALY_WINDOW });
    return detect(await query<AnomalyRow>(s.sql, s.params), ANOMALY_WINDOW);
  } catch (err) {
    console.error(`[alerts] baselines not read: ${message(err)}`);
    return undefined;
  }
}

// Services with anomalies at the previous tick (the anomaly rule fires on the second in a row).
// shortcut: kept in memory, so a restart delays a new anomaly alert by one tick; open alerts are unaffected (they live in everscope_alerts).
let pending = new Set<string>();

async function tick(url: URL, opts: CardOptions) {
  await ensureAlertTables();
  const [services, instances, latest, rules, slos, errors, baselines] = await Promise.all([
    query<ServiceRow>(SERVICES),
    query<InstanceRow>(INSTANCES),
    query<Latest>(LATEST),
    loadRuleRows(), // per-service settings, read every tick so saves apply on the next one
    sloRows(),
    resolvedGroups(),
    baselineRows(),
  ]);
  const alerts = evaluate(services, instances, latest, toSettings(rules), Date.now() / 1000, slos, errors, baselines, pending);
  pending = new Set(baselines?.filter((b) => b.anomalies.length).map((b) => b.service));
  for (const a of alerts) {
    const summary =
      a.rule === "service_critical" ? `n=${a.n ?? 0} err=${(a.errorPct ?? 0).toFixed(1)}% p95=${Math.round(a.p95 ?? 0)}ms`
      : a.rule === "slo_burn" ? (a.slo ? `slo=${a.slo.name} 1h=${a.slo.burn1h.toFixed(1)}x 5m=${a.slo.burn5m.toFixed(1)}x` : "slo deleted")
      : a.rule === "error_regressed" ? `type=${a.errorType ?? "-"} last=${a.ago ?? "-"}s`
      : a.rule === "anomaly" ? a.anomalies?.map((x) => `${x.kind}=${+x.cur.toFixed(1)}/${+x.base.toFixed(1)}`).join(" ") || "none"
      : `ago=${a.ago ?? "-"}s`;
    try {
      await send(url, buildCard(a, opts));
      // Recorded only after a successful send, so a failed send is retried next tick.
      await exec(INSERT, { key: a.key, rule: a.rule, service: a.service, instance: a.instance, state: a.state, summary });
      console.log(`[alerts] sent ${a.state} ${a.key}`);
    } catch (err) {
      console.error(`[alerts] ${a.state} ${a.key} not sent: ${message(err)}`);
    }
  }
}

export function startAlerts() {
  const g = globalThis as { __everscopeAlerts?: boolean };
  if (g.__everscopeAlerts) return; // register() can run again on dev HMR
  g.__everscopeAlerts = true;

  const url = webhookUrl(process.env.TEAMS_WEBHOOK_URL);
  if (!url) {
    console.error("[alerts] TEAMS_WEBHOOK_URL must be an https URL; Teams alerts disabled");
    return;
  }
  const baseUrl = process.env.EVERSCOPE_URL || "http://localhost:3000";
  if (!["http:", "https:"].includes(URL.parse(baseUrl)?.protocol ?? "")) {
    console.error("[alerts] EVERSCOPE_URL must be an http(s) URL such as https://apm.example.com; Teams alerts disabled");
    return;
  }
  const opts: CardOptions = { locale: alertLocale(process.env.ALERT_LOCALE), baseUrl };
  // Capped at a day: above ~24.8 days setInterval overflows and fires every 1 ms.
  const sec = Math.min(86_400, Math.max(15, Number(process.env.ALERT_INTERVAL_SEC) || 60));
  let running = false;
  const run = async () => {
    if (running) return; // previous tick still in flight
    running = true;
    try {
      await tick(url, opts);
    } catch (err) {
      console.error(`[alerts] evaluation failed: ${message(err)}`);
    } finally {
      running = false;
    }
  };
  setInterval(run, sec * 1000).unref();
  void run();
  console.log(`[alerts] Teams alerts on, every ${sec}s`);
}
