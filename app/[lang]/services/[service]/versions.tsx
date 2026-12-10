import { Fragment } from "react";
import Link from "next/link";
import { query } from "@/lib/clickhouse";
import { INSTANCE_COL, scopeWhere, setInstances } from "@/lib/scope";
import { RAW_TTL_SECONDS } from "@/lib/rollups";
import { clipWindow, setWindow, windowParams, windowWhere, type TimeWindow } from "@/lib/time-window";
import { compareVersions, REGRESSION, type VersionStats } from "@/lib/versions";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";

const MAX_VERSIONS = 20;

// Async Server Component; the service page wraps it in <Suspense>.
// Raw spans only: the rollup has no version column, so windows past raw retention are clipped to it.
export default async function Versions({
  service,
  instances,
  range,
  w,
  locale,
  dict,
}: {
  service: string;
  instances: string[];
  range: string;
  w: TimeWindow;
  locale: Locale;
  dict: Dictionary;
}) {
  const t = dict.service;
  const scope = scopeWhere({ instances });
  const raw = clipWindow(w, RAW_TTL_SECONDS);
  const stats = await query<VersionStats>(
    `SELECT ResourceAttributes['service.version'] AS version, count() AS n, countIf(StatusCode = 'Error') AS errors,
            avg(Duration) / 1e6 AS avg, quantile(0.95)(Duration) / 1e6 AS p95,
            toUnixTimestamp(min(Timestamp)) AS first, toUnixTimestamp(max(Timestamp)) AS last,
            arraySort(groupUniqArray(${INSTANCE_COL})) AS instances
     FROM otel_traces
     WHERE ServiceName = {service:String} AND SpanKind = 'Server' AND ${windowWhere(raw, "Timestamp")}${scope.sql}
     GROUP BY version ORDER BY last DESC LIMIT {limit:UInt32}`,
    { service, ...windowParams(raw), limit: MAX_VERSIONS, ...scope.params },
  );
  if (stats.length === 0) return null; // no traffic: the charts already say "no data"

  const rows = compareVersions(stats);
  const path = `/${locale}/services/${encodeURIComponent(service)}`;
  const int = new Intl.NumberFormat(locale);
  const ms = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const signedPct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 0, signDisplay: "exceptZero" });
  const signed = new Intl.NumberFormat(locale, { maximumFractionDigits: 2, signDisplay: "exceptZero" });
  // A window starting a day or more ago can span days, so add the date (as recent-logs does).
  const time = new Intl.DateTimeFormat(locale, {
    ...(w.now - w.from >= 86400 && { month: "numeric", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const th = "px-3 py-2 font-medium text-right";
  const td = "px-3 py-2 text-right tabular-nums whitespace-nowrap";
  const delta = (bad: boolean) => `ml-1.5 text-xs ${bad ? "text-red-600 dark:text-red-400 font-semibold" : "opacity-60"}`;

  return (
    <section>
      <h2 className="text-lg font-semibold mb-2">{t.versions}</h2>
      {rows.every((r) => !r.version) ? (
        <p className="text-sm opacity-60">{t.versionsMissing}</p>
      ) : (
        <>
          <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10">
            <table className="w-full text-sm">
              <thead className="bg-black/5 dark:bg-white/5">
                <tr>
                  <th className="px-3 py-2 font-medium text-left">{t.version}</th>
                  <th className="px-3 py-2 font-medium text-left">{t.instances}</th>
                  <th className={th}>{t.seenPeriod}</th>
                  <th className={th}>{t.count}</th>
                  <th className={th}>{t.avgMs}</th>
                  <th className={th}>{t.p95Ms}</th>
                  <th className={th}>{t.errorRate}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const ids = r.instances.filter(Boolean);
                  const label = r.version || t.noVersion;
                  return (
                    <tr key={r.version} className="border-t border-black/10 dark:border-white/10">
                      <td className="px-3 py-2">
                        <span className="font-mono font-medium break-all">{label}</span>{" "}
                        {r.regressed && (
                          <span className="ml-1 rounded px-1.5 py-0.5 text-xs font-medium whitespace-nowrap bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300">
                            {t.regressed}
                          </span>
                        )}
                        {r.base && (
                          <div className="text-xs opacity-60">
                            {t.vsPrevious}: <span className="font-mono">{r.base.version || t.noVersion}</span>
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 font-mono text-xs">
                        {ids.length > 0 ? (
                          <Link
                            href={`${path}?${setWindow(setInstances(new URLSearchParams({ range }), ids), w)}`}
                            title={t.showVersionInstances.replace("{v}", label)}
                            className="text-sky-600 hover:underline dark:text-sky-400"
                          >
                            {/* Wrap between ids, never inside one. */}
                            {ids.map((id, i) => (
                              <Fragment key={id}>
                                {i > 0 && ", "}
                                <span className="whitespace-nowrap">{id}</span>
                              </Fragment>
                            ))}
                          </Link>
                        ) : (
                          "–"
                        )}
                      </td>
                      <td className={td}>
                        {time.format(r.first * 1000)} – {time.format(r.last * 1000)}
                      </td>
                      <td className={td}>{int.format(r.n)}</td>
                      <td className={td}>{ms.format(r.avg)}</td>
                      <td className={td}>
                        {ms.format(r.p95)}
                        {r.dP95 !== null && (
                          <span className={delta(r.dP95 >= REGRESSION.p95Ratio && r.p95 - r.base!.p95 >= REGRESSION.p95Ms)}>
                            {signedPct.format(r.dP95)}
                          </span>
                        )}
                      </td>
                      <td className={td}>
                        {pct.format(r.errPct)}%
                        {r.dErrPp !== null && (
                          <span className={delta(r.dErrPp >= REGRESSION.errPp)}>{signed.format(r.dErrPp)}pp</span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-1 text-xs opacity-60">
            {t.versionsNote
              .replace("{pp}", String(REGRESSION.errPp))
              .replace("{pct}", String(REGRESSION.p95Ratio * 100))
              .replace("{ms}", String(REGRESSION.p95Ms))}
          </p>
        </>
      )}
    </section>
  );
}
