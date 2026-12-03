import Link from "next/link";
import { query } from "@/lib/clickhouse";
import { minSeverity } from "@/lib/severity";
import { INSTANCE_COL } from "@/lib/scope";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";

type Slow = { service: string; endpoint: string; p95Ms: number; calls: number; instance: string };
type Err = { service: string; endpoint: string; errors: number; errorPct: number; instance: string; instances: number };
type Recent = { t: number; traceId: string; service: string; instance: string; endpoint: string; message: string };

const WHERE = "Timestamp >= now() - INTERVAL 5 MINUTE AND SpanKind = 'Server'";

// Async Server Component; the dashboard page wraps it in <Suspense>.
export default async function HotspotsPanel({ locale, t }: { locale: Locale; t: Dictionary["hotspots"] }) {
  const [slow, errs, recent] = await Promise.all([
    query<Slow>(`
      SELECT ServiceName AS service, SpanName AS endpoint, quantile(0.95)(Duration) / 1e6 AS p95Ms, count() AS calls,
        argMax(${INSTANCE_COL}, Duration) AS instance
      FROM otel_traces WHERE ${WHERE}
      GROUP BY service, endpoint HAVING calls >= 10 ORDER BY p95Ms DESC LIMIT 5`),
    query<Err>(`
      SELECT ServiceName AS service, SpanName AS endpoint, countIf(StatusCode = 'Error') AS errors, errors * 100 / count() AS errorPct,
        topKIf(1)(${INSTANCE_COL}, StatusCode = 'Error')[1] AS instance, uniqIf(${INSTANCE_COL}, StatusCode = 'Error') AS instances
      FROM otel_traces WHERE ${WHERE}
      GROUP BY service, endpoint HAVING errors > 0 ORDER BY errors DESC LIMIT 5`),
    // One row per trace (an error is seen once per hop), preferring the span that explains it:
    // StatusMessage, else the first exception event's message, else the trace's first ERROR log, else the HTTP status code.
    query<Recent>(`
      SELECT r.t AS t, r.traceId AS traceId, r.service AS service, r.instance AS instance, r.endpoint AS endpoint,
             multiIf(r.raw != '', r.raw, l.body != '', l.body, r.http != '', concat('HTTP ', r.http), '') AS message
      FROM (
        SELECT toUnixTimestamp64Milli(Timestamp) AS t, TraceId AS traceId, ServiceName AS service, ${INSTANCE_COL} AS instance, SpanName AS endpoint,
               if(StatusMessage != '', StatusMessage,
                  arrayFirst((a, n) -> n = 'exception', Events.Attributes, Events.Name)['exception.message']) AS raw,
               SpanAttributes['http.response.status_code'] AS http
        FROM otel_traces WHERE ${WHERE} AND StatusCode = 'Error'
        ORDER BY raw = '', Timestamp DESC LIMIT 1 BY TraceId) AS r
      LEFT JOIN (
        SELECT TraceId, argMin(Body, Timestamp) AS body FROM otel_logs
        WHERE Timestamp >= now() - INTERVAL 5 MINUTE AND SeverityNumber >= ${minSeverity.error} AND TraceId != ''
        GROUP BY TraceId) AS l ON l.TraceId = r.traceId
      ORDER BY t DESC LIMIT ${RECENT}`),
  ]);

  const n0 = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const svc = (s: string) => `/${locale}/services/${encodeURIComponent(s)}`;
  const inst = (s: string, i: string, label = i) =>
    i && (
      <Link href={`${svc(s)}?instance=${encodeURIComponent(i)}`} title={label} className="block truncate text-[11px] leading-[13px] text-black/60 hover:underline dark:text-white/60">
        {label}
      </Link>
    );

  return (
    <section aria-labelledby="hotspots-title">
      <div className="mb-1 flex items-baseline gap-2">
        <h2 id="hotspots-title" className="text-sm font-semibold">{t.title}</h2>
        <span className="text-xs text-black/60 dark:text-white/60">{t.window}</span>
      </div>
      <div className="grid gap-x-6 gap-y-3 [@media(min-width:80rem)_and_(min-height:760px)]:grid-cols-[1fr_1fr_1.3fr]">
        <Sub title={t.slowest} hint={t.slowestHint}>
          {slow.length === 0 ? (
            <Empty>{t.noSlow}</Empty>
          ) : (
            <Table head={[[t.service, "w-[32%]"], [t.endpoint, ""], [t.p95, "w-[20%] text-right"], [t.calls, "w-[15%] text-right"]]}>
              {slow.map((r) => (
                <tr key={r.service + r.endpoint} className={ROW}>
                  <Cell title={r.service}>{r.service}{inst(r.service, r.instance, t.slowestOn.replace("{instance}", r.instance))}</Cell>
                  <Cell><Link href={svc(r.service)} title={r.endpoint} className="hover:underline">{r.endpoint}</Link></Cell>
                  <Num>{n0.format(r.p95Ms)}</Num>
                  <Num>{n0.format(r.calls)}</Num>
                </tr>
              ))}
            </Table>
          )}
        </Sub>
        <Sub title={t.mostErrors}>
          {errs.length === 0 ? (
            <Empty ok>{t.noErrors}</Empty>
          ) : (
            <Table head={[[t.service, "w-[32%]"], [t.endpoint, ""], [t.errors, "w-[16%] text-right"], [t.errorRate, "w-[18%] text-right"]]}>
              {errs.map((r) => (
                <tr key={r.service + r.endpoint} className={ROW}>
                  <Cell title={r.service}>
                    {r.service}
                    {inst(r.service, r.instance, r.instances > 1 ? t.mostlyOn.replace("{instance}", r.instance) : r.instance)}
                  </Cell>
                  <Cell><Link href={svc(r.service)} title={r.endpoint} className="hover:underline">{r.endpoint}</Link></Cell>
                  <Num className="font-semibold text-red-600 dark:text-red-400">{n0.format(r.errors)}</Num>
                  <Num>{pct.format(r.errorPct / 100)}</Num>
                </tr>
              ))}
            </Table>
          )}
        </Sub>
        <Sub
          title={t.recentErrors}
          more={
            <Link href={`/${locale}/logs?level=error&range=15m`} className="text-blue-600 hover:underline dark:text-blue-400">
              {t.viewInLogs}
            </Link>
          }
        >
          {recent.length === 0 ? (
            <Empty ok>{t.noErrors}</Empty>
          ) : (
            <Table head={[[t.time, "w-[19%]"], [t.service, "w-[25%]"], [t.endpoint, "w-[31%]"], [t.message, ""]]}>
              {recent.map((r) => {
                const href = `/${locale}/traces/${r.traceId}`;
                return (
                  <tr key={r.traceId} className={ROW}>
                    <Cell className="tabular-nums"><Link href={href} className="hover:underline">{time.format(r.t)}</Link></Cell>
                    <Cell title={r.service}>{r.service}{inst(r.service, r.instance)}</Cell>
                    <Cell><Link href={href} title={r.endpoint} className="hover:underline">{r.endpoint}</Link></Cell>
                    <Cell className="text-red-600 dark:text-red-400" title={r.message}>{r.message || "—"}</Cell>
                  </tr>
                );
              })}
            </Table>
          )}
        </Sub>
      </div>
    </section>
  );
}

const ROW = "border-t border-black/10 dark:border-white/10";
// shortcut: recent errors are capped to keep the dashboard on one screen; the logs page has the rest.
const RECENT = 5;

function Sub({ title, hint, more, children }: { title: string; hint?: string; more?: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <h3 className="flex items-baseline gap-2 text-sm font-medium">
        <span className="shrink-0">{title}</span>
        {hint && <span className="truncate text-xs font-normal text-black/60 dark:text-white/60">{hint}</span>}
        {more && <span className="ml-auto shrink-0 text-xs font-normal">{more}</span>}
      </h3>
      {children}
    </div>
  );
}

// head: [label, th classes (width/alignment)] per column; table-fixed so long cells truncate.
function Table({ head, children }: { head: [string, string][]; children: React.ReactNode }) {
  return (
    <table className="w-full table-fixed text-xs leading-4">
      <thead className="text-left text-black/60 dark:text-white/60">
        <tr>
          {head.map(([h, c]) => (
            <th key={h} scope="col" className={`px-1.5 py-0.5 align-bottom font-medium ${c}`}>{h}</th>
          ))}
        </tr>
      </thead>
      <tbody>{children}</tbody>
    </table>
  );
}

function Cell({ className = "", title, children }: { className?: string; title?: string; children: React.ReactNode }) {
  return <td title={title} className={`truncate px-1.5 py-0.5 ${className}`}>{children}</td>;
}

function Num({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <td className={`px-1.5 py-0.5 text-right tabular-nums ${className}`}>{children}</td>;
}

function Empty({ ok, children }: { ok?: boolean; children: React.ReactNode }) {
  return (
    <p className={`py-3 text-center text-sm ${ok ? "text-emerald-700 dark:text-emerald-400" : "text-black/60 dark:text-white/60"}`}>
      {ok && <span aria-hidden="true">✓ </span>}
      {children}
    </p>
  );
}
