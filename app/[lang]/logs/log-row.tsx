// One log line, expandable to its full body and attributes.
// No server-only imports: a Client Component (live tail) can render it too; strings and locale come in as props.
import LogDetails from "./log-details";
import type { Locale } from "@/i18n/config";
import type { en } from "@/i18n/logs";
import { levelClass, levelOf } from "@/lib/severity";
import type { LogFilters } from "@/lib/logs";

export type LogRecord = {
  id: string;
  ms: number;
  TraceId: string;
  SpanId: string;
  SeverityNumber: number;
  SeverityText: string;
  ServiceName: string;
  Body: string;
  LogAttributes: Record<string, string>;
  ResourceAttributes: Record<string, string>;
};

export type LogStrings = typeof en;

/** SELECT list producing a LogRecord; `id` is the row key (stable across queries, so the live tail can dedupe). */
export const logColumns = `toString(cityHash64(Timestamp, ServiceName, SpanId, Body)) AS id,
  toUnixTimestamp64Milli(Timestamp) AS ms,
  TraceId, SpanId, SeverityNumber, SeverityText, ServiceName, Body, LogAttributes, ResourceAttributes`;

/** Shared by the header and every row so the columns line up. Below sm the message wraps onto its own line. */
export const logGrid =
  "grid-cols-[auto_auto_minmax(0,1fr)_1rem] sm:grid-cols-[9.5rem_4rem_8rem_minmax(0,1fr)_1rem] items-center gap-x-3 gap-y-1 px-3";

/** Column headings above a list of LogRows (visual only: each row's content is self-describing). */
export function LogHeader({ t }: { t: LogStrings }) {
  return (
    <div className={`hidden sm:grid ${logGrid} bg-black/5 py-2 text-sm font-medium dark:bg-white/5`} aria-hidden="true">
      <span>{t.time}</span>
      <span>{t.level}</span>
      <span>{t.service}</span>
      <span>{t.message}</span>
      <span />
    </div>
  );
}

export const instanceOf = (log: LogRecord) => log.ResourceAttributes["service.instance.id"] ?? "";

/** `filters` are the list's current filters: the "this instance only" link keeps them. */
export default function LogRow({ log, filters, locale, t }: { log: LogRecord; filters: LogFilters; locale: Locale; t: LogStrings }) {
  const instance = instanceOf(log);
  const level = levelOf(log.SeverityNumber);
  // A page can span midnight (6h/24h ranges): show the date on rows that are not from today.
  const today = new Date(log.ms).toDateString() === new Date().toDateString();
  const time = new Intl.DateTimeFormat(locale, {
    ...(today ? {} : { month: "2-digit", day: "2-digit" }),
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
    hourCycle: "h23",
  }).format(log.ms);
  const full = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }).format(log.ms);

  return (
    <li className="border-t border-black/10 dark:border-white/10">
      <LogDetails log={log} filters={filters} locale={locale} t={t}>
        {/* Text only: links inside <summary> (a button) are unreachable for screen readers; they live in the panel. */}
        <summary
          className={`grid ${logGrid} cursor-pointer list-none py-1.5 text-sm hover:bg-black/5 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden`}
        >
          <time dateTime={new Date(log.ms).toISOString()} title={full} className="font-mono text-xs tabular-nums opacity-70">
            {time}
          </time>
          <span className={`w-fit rounded px-1.5 py-0.5 text-xs font-medium ${levelClass[level]}`}>{t.levels[level]}</span>
          <span className="min-w-0" title={instance ? `${log.ServiceName} · ${t.instance}: ${instance}` : undefined}>
            <span className="block truncate">{log.ServiceName}</span>
            {instance && <span className="block truncate font-mono text-[11px] opacity-60">{instance}</span>}
          </span>
          <span className="order-last col-span-full truncate font-mono text-xs sm:order-none sm:col-span-1">
            {log.Body.split("\n", 1)[0]}
          </span>
          <svg
            viewBox="0 0 16 16"
            className="size-3 opacity-60 transition-transform group-open:rotate-90"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M6 3l5 5-5 5" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </summary>
      </LogDetails>
    </li>
  );
}
