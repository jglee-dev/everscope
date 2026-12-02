import Link from "next/link";
import { query } from "@/lib/clickhouse";
import { buildWhere, paginate, toSearch, type LogFilters } from "@/lib/logs";
import type { Locale } from "@/i18n/config";
import LogRow, { LogHeader, logColumns, type LogRecord, type LogStrings } from "./log-row";

const PAGE = 100;

export default async function LogTable({ filters, locale, t }: { filters: LogFilters; locale: Locale; t: LogStrings }) {
  const { where, params } = buildWhere(filters);
  const { rows, next } = paginate(
    await query<LogRecord>(
      `SELECT ${logColumns}
       FROM otel_logs WHERE ${where}
       ORDER BY Timestamp DESC LIMIT {limit:UInt32}`,
      { ...params, limit: PAGE + 1 },
    ),
    PAGE,
  );

  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-black/10 p-8 text-center dark:border-white/10">
        <p className="font-medium">{t.empty}</p>
        <p className="text-sm opacity-60">{t.emptyHint}</p>
      </div>
    );
  }

  const link = "text-sm text-sky-700 hover:underline dark:text-sky-400";
  return (
    <section className="space-y-3">
      <div className="rounded-lg border border-black/10 dark:border-white/10">
        <LogHeader t={t} />
        <ul aria-label={t.title}>
          {rows.map((log) => (
            <LogRow key={log.id} log={log} filters={filters} locale={locale} t={t} />
          ))}
        </ul>
      </div>
      <nav className="flex justify-between">
        {filters.before !== undefined ? (
          <Link href={`/${locale}/logs?${toSearch(filters, { before: undefined })}`} className={link}>
            {t.newest}
          </Link>
        ) : (
          <span />
        )}
        {next !== undefined && (
          <Link href={`/${locale}/logs?${toSearch(filters, { before: next })}`} className={link}>
            {t.older}
          </Link>
        )}
      </nav>
    </section>
  );
}
