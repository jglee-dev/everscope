import Link from "next/link";
import { query } from "@/lib/clickhouse";
import { scopeWhere, setInstances } from "@/lib/scope";
import { RANGES as LOG_RANGES } from "@/lib/logs";
import { RAW_TTL_SECONDS } from "@/lib/rollups";
import { clipWindow, setWindow, windowParams, windowWhere, type TimeWindow } from "@/lib/time-window";
import { levelClass, levelOf, minSeverity } from "@/lib/severity";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";

type Row = { t: number; sev: number; traceId: string; body: string };

// Async Server Component; the service page wraps it in <Suspense>.
export default async function RecentLogs({
  service,
  instances,
  range,
  w,
  locale,
  dict,
}: {
  service: string;
  instances: string[];
  range: string; // log explorer range when it has one (it stops at 24h)
  w: TimeWindow;
  locale: Locale;
  dict: Dictionary;
}) {
  const t = dict.service;
  const scope = scopeWhere({ instances });
  const raw = clipWindow(w, RAW_TTL_SECONDS);
  const rows = await query<Row>(
    `SELECT toUnixTimestamp64Milli(Timestamp) AS t, SeverityNumber AS sev, TraceId AS traceId, Body AS body
     FROM otel_logs
     WHERE ServiceName = {service:String} AND SeverityNumber >= {min:UInt8}
       AND ${windowWhere(raw, "Timestamp")}${scope.sql}
     ORDER BY Timestamp DESC LIMIT 10`,
    { service, min: minSeverity.warn, ...windowParams(raw), ...scope.params },
  );
  // A window starting a day or more ago can show earlier days' lines, so add the date.
  const time = new Intl.DateTimeFormat(locale, {
    ...(w.now - w.from >= 86400 && { month: "numeric", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });

  return (
    <section>
      <div className="mb-2 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-lg font-semibold">{t.recentLogs}</h2>
        <Link
          href={`/${locale}/logs?${setWindow(setInstances(new URLSearchParams({ service, level: "warn", range: range in LOG_RANGES ? range : "24h" }), instances), w)}`}
          className="text-sm text-sky-600 dark:text-sky-400 hover:underline"
        >
          {t.viewAllLogs}
        </Link>
      </div>
      {rows.length === 0 ? (
        <p className="text-sm opacity-60">{t.noRecentLogs}</p>
      ) : (
        <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10">
          <table className="w-full table-fixed text-sm">
            <thead className="bg-black/5 dark:bg-white/5">
              <tr>
                <th className={`${w.now - w.from >= 86400 ? "w-36" : "w-24"} px-3 py-2 font-medium text-left`}>{t.time}</th>
                <th className="w-20 px-3 py-2 font-medium text-left">{t.level}</th>
                <th className="px-3 py-2 font-medium text-left">{t.message}</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r, i) => {
                const level = levelOf(r.sev);
                return (
                  <tr key={i} className="border-t border-black/10 dark:border-white/10">
                    <td className="px-3 py-2 tabular-nums">
                      {r.traceId ? (
                        <Link
                          href={`/${locale}/traces/${r.traceId}`}
                          title={t.openTrace}
                          className="text-sky-600 dark:text-sky-400 hover:underline"
                        >
                          {time.format(r.t)}
                        </Link>
                      ) : (
                        time.format(r.t)
                      )}
                    </td>
                    <td className="px-3 py-2">
                      <span className={`rounded px-1.5 py-0.5 text-xs font-medium ${levelClass[level]}`}>
                        {dict.logs.levels[level]}
                      </span>
                    </td>
                    {/* Stack traces are multi-line: show the first line, the full body on hover. */}
                    <td className="px-3 py-2 font-mono text-xs truncate" title={r.body}>
                      {r.body.split("\n", 1)[0]}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
