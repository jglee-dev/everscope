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
    // On fit screens the list fills the rest of the page and scrolls inside under a sticky header; paging stays below it.
    <section className="space-y-3 fit:flex fit:min-h-0 fit:flex-1 fit:flex-col fit:gap-2 fit:space-y-0">
      <div className="rounded-lg border border-black/10 fit:min-h-0 fit:overflow-auto dark:border-white/10">
        <div className="bg-background fit:sticky fit:top-0 fit:z-10">
          <LogHeader t={t} />
        </div>
        <ul aria-label={t.title}>
          {rows.map((log) => (
            <LogRow key={log.id} log={log} filters={filters} locale={locale} t={t} />
          ))}
        </ul>
      </div>
      <nav className="flex shrink-0 justify-between">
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
