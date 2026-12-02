"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n/config";
import { toSearch, type LogFilters } from "@/lib/logs";
import { instanceOf, type LogRecord, type LogStrings } from "./log-row";

/**
 * A log row's <details>. The expanded panel (body, attributes, multi-KB stack traces) renders only once opened,
 * so a 100-row page does not ship every panel as HTML plus its React tree.
 */
export default function LogDetails({
  log,
  filters,
  locale,
  t,
  children,
}: {
  log: LogRecord;
  filters: LogFilters;
  locale: Locale;
  t: LogStrings;
  children: ReactNode; // the <summary>
}) {
  const [open, setOpen] = useState(false);
  const instance = instanceOf(log);
  return (
    <details className="group" onToggle={(e) => setOpen(e.currentTarget.open)}>
      {children}
      {open && (
        <div className="space-y-3 bg-black/[0.03] px-3 py-3 text-sm dark:bg-white/[0.03]">
          <pre className="whitespace-pre-wrap break-all font-mono text-xs">{log.Body}</pre>
          <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-1 text-xs">
            <dt className="opacity-60">{t.service}</dt>
            <dd>
              <Link
                href={`/${locale}/services/${encodeURIComponent(log.ServiceName)}`}
                className="text-sky-700 hover:underline dark:text-sky-400"
              >
                {log.ServiceName}
              </Link>
            </dd>
            <dt className="opacity-60">{t.instance}</dt>
            <dd className="font-mono break-all">
              {instance ? (
                <Link
                  href={`/${locale}/logs?${toSearch(filters, { service: log.ServiceName, instances: [instance], before: undefined })}`}
                  title={t.filterByInstance}
                  className="text-sky-700 hover:underline dark:text-sky-400"
                >
                  {instance}
                </Link>
              ) : (
                t.none
              )}
            </dd>
            <dt className="opacity-60">{t.severityText}</dt>
            <dd className="font-mono">{log.SeverityText || t.none}</dd>
            <dt className="opacity-60">{t.traceId}</dt>
            <dd className="font-mono break-all">
              {log.TraceId ? (
                <>
                  <Link
                    href={`/${locale}/traces/${log.TraceId}`}
                    title={t.openTrace}
                    className="text-sky-700 hover:underline dark:text-sky-400"
                  >
                    {log.TraceId}
                  </Link>
                  {" · "}
                  <Link
                    href={`/${locale}/logs?traceId=${log.TraceId}&range=24h`}
                    className="text-sky-700 hover:underline dark:text-sky-400"
                  >
                    {t.traceLogs}
                  </Link>
                </>
              ) : (
                t.none
              )}
            </dd>
            <dt className="opacity-60">{t.spanId}</dt>
            <dd className="font-mono">{log.SpanId || t.none}</dd>
          </dl>
          <Attributes title={t.logAttributes} attrs={log.LogAttributes} none={t.none} />
          <Attributes title={t.resourceAttributes} attrs={log.ResourceAttributes} none={t.none} />
        </div>
      )}
    </details>
  );
}

function Attributes({ title, attrs, none }: { title: string; attrs: Record<string, string>; none: string }) {
  const entries = Object.entries(attrs).sort(([a], [b]) => a.localeCompare(b));
  return (
    <section>
      <h3 className="mb-1 text-xs font-medium opacity-60">{title}</h3>
      {entries.length === 0 ? (
        <p className="text-xs opacity-60">{none}</p>
      ) : (
        <dl className="grid grid-cols-[max-content_minmax(0,1fr)] gap-x-4 gap-y-0.5 font-mono text-xs">
          {entries.map(([k, v]) => (
            <div key={k} className="contents">
              <dt className="opacity-70">{k}</dt>
              {/* whitespace-pre-wrap keeps exception.stacktrace readable */}
              <dd className="whitespace-pre-wrap break-all">{v}</dd>
            </div>
          ))}
        </dl>
      )}
    </section>
  );
}
