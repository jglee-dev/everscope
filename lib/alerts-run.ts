// In-process alert scheduler (Node runtime only; started from instrumentation.ts, with or without a channel to send to).
// shortcut: with several app replicas each one evaluates and sends, so alerts repeat per replica;
// move evaluation to a single scheduler (cron job or leader election) when scaling out.
import { exec, query } from "@/lib/clickhouse";
import { INSTANCE_COL } from "@/lib/scope";
import { ANOMALY_WINDOW, buildMessage, envOptions, evaluate, type CardOptions, type InstanceRow, type Latest, type Message, type ServiceRow } from "@/lib/alerts";
import { ensureAlertTables, loadRuleRows, toSettings } from "@/lib/alert-rules";
import { envChannel, ensureChannelTables, loadChannels, recordDelivery, usable, type Channel } from "@/lib/alert-channels";
import { createDelivery } from "@/lib/alert-delivery";
import { ensureSloTable, loadSlos, SLO_LIMIT, sloBurns, statsSql, type SloStats } from "@/lib/slo";
import { ensureErrorStatusTable, loadResolvedGroups } from "@/lib/error-status";
import { freePct, loadDisks, loadIngest, recordRun } from "@/lib/health";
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
  argMax(state, ts) AS state, dateDiff('second', max(ts), now64(3)) AS age, argMaxIf(summary, ts, a.state = 'firing') AS fired -- a.state: the column, not the argMax alias above
FROM everscope_alerts AS a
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

/** One of the system inputs (telemetry arrival, disks); undefined if unreadable, so the other rules still run. */
const systemInput = <T>(what: string, p: Promise<T>) =>
  p.catch((err) => {
    console.error(`[alerts] ${what} not read: ${message(err)}`);
    return undefined;
  });

// The last channel list read: a failed read must neither stop evaluation nor drop pending retries.
let channels: Channel[] = envChannel();
async function readChannels() {
  try {
    await ensureChannelTables();
    channels = await loadChannels();
  } catch (err) {
    console.error(`[alerts] channels not read, using the previous list: ${message(err)}`);
  }
}

const deliver = createDelivery();

// Services with anomalies at the previous tick (the anomaly rule fires on the second in a row).
// shortcut: kept in memory, so a restart delays a new anomaly alert by one tick; open alerts are unaffected (they live in everscope_alerts).
let pending = new Set<string>();

/** One evaluation; false when a detected alert could not be recorded (ClickHouse reads but does not write, e.g. a full disk). */
async function tick(opts: CardOptions): Promise<boolean> {
  await ensureAlertTables();
  const [services, instances, latest, rules, slos, errors, baselines, ingest, disks] = await Promise.all([
    query<ServiceRow>(SERVICES),
    query<InstanceRow>(INSTANCES),
    query<Latest>(LATEST),
    loadRuleRows(), // per-service settings, read every tick so saves apply on the next one
    sloRows(),
    resolvedGroups(),
    baselineRows(),
    systemInput("telemetry arrival", loadIngest()),
    systemInput("disks", loadDisks()),
    readChannels(), // every tick too, so a disabled or deleted channel drops its pending retries
  ]);
  const alerts = evaluate(services, instances, latest, toSettings(rules), Date.now() / 1000, slos, errors, baselines, pending, { ingest, disks });
  pending = new Set(baselines?.filter((b) => b.anomalies.length).map((b) => b.service));
  const messages: Message[] = [];
  let recorded = true;
  for (const a of alerts) {
    const summary =
      a.rule === "service_critical" ? `n=${a.n ?? 0} err=${(a.errorPct ?? 0).toFixed(1)}% p95=${Math.round(a.p95 ?? 0)}ms`
      : a.rule === "slo_burn" ? (a.slo ? `slo=${a.slo.name} 1h=${a.slo.burn1h.toFixed(1)}x 5m=${a.slo.burn5m.toFixed(1)}x` : "slo deleted")
      : a.rule === "error_regressed" ? `type=${a.errorType ?? "-"} last=${a.ago ?? "-"}s`
      : a.rule === "anomaly" ? a.anomalies?.map((x) => `${x.kind}=${+x.cur.toFixed(1)}/${+x.base.toFixed(1)}`).join(" ") || "none"
      : a.rule === "disk_low" ? (a.disk ? `disk=${a.disk.name} free=${(a.disk.free / 1e9).toFixed(1)}GB/${freePct(a.disk).toFixed(1)}%` : "-")
      : `ago=${a.ago ?? "-"}s`;
    try {
      const m = buildMessage(a, opts); // before the insert: a recorded alert is never detected again, so it must be sendable
      // Recorded first, whatever happens to its delivery; not recorded = detected again on the next tick, so not sent either.
      await exec(INSERT, { key: a.key, rule: a.rule, service: a.service, instance: a.instance, state: a.state, summary });
      messages.push(m);
      console.log(`[alerts] ${a.state} ${a.key}`);
    } catch (err) {
      recorded = false;
      console.error(`[alerts] ${a.state} ${a.key} not recorded: ${message(err)}`);
    }
  }

  for (const r of await deliver(channels.filter(usable), messages)) {
    if (r.error || r.lost) console.error(`[alerts] channel ${r.id}: ${r.error || "delivered"}${r.lost ? `; gave up on ${r.lost} alert(s)` : ""}`);
    await recordDelivery(r.id, r.error).catch((err) => console.error(`[alerts] channel ${r.id}: result not stored: ${message(err)}`));
  }
  return recorded;
}

export function startAlerts() {
  const g = globalThis as { __everscopeAlerts?: boolean };
  if (g.__everscopeAlerts) return; // register() can run again on dev HMR
  g.__everscopeAlerts = true;

  if (channels.some((c) => !c.url)) console.error("[alerts] TEAMS_WEBHOOK_URL must be an https URL; ignored");
  const opts = envOptions();
  // Capped at a day: above ~24.8 days setInterval overflows and fires every 1 ms.
  const sec = Math.min(86_400, Math.max(15, Number(process.env.ALERT_INTERVAL_SEC) || 60));
  let running = false;
  const run = async () => {
    if (running) return; // previous tick still in flight
    running = true;
    const at = Date.now();
    let ok = false;
    try {
      ok = await tick(opts);
    } catch (err) {
      console.error(`[alerts] evaluation failed: ${message(err)}`);
    } finally {
      running = false;
      recordRun({ at, ms: Date.now() - at, ok, everySec: sec });
    }
  };
  setInterval(run, sec * 1000).unref();
  void run();
  console.log(`[alerts] evaluating every ${sec}s`);
}
