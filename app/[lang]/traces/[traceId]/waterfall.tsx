"use client";

import { useState, type ReactNode } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { levelClass, minSeverity } from "@/lib/severity";
import { logsBySpan, serviceColor, serviceHref, type Span, type TraceLog } from "./tree";
import TraceLogs from "./trace-logs";

type Props = {
  spans: (Span & { depth: number })[];
  services: string[];
  totalNs: number;
  logs: TraceLog[];
  logLimit: number;
  startMs: number;
  logsHref: string;
  t: Dictionary["trace"];
  locale: Locale;
};

export default function Waterfall({ spans, services, totalNs, logs, logLimit, startMs, logsHref, t, locale }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const selected = spans.find((s) => s.SpanId === selectedId);
  const ms = new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", maximumFractionDigits: 2 });
  const pct = (ns: number) => `${(ns / (totalNs || 1)) * 100}%`;
  const logStats = logsBySpan(logs);
  const num = new Intl.NumberFormat(locale);

  return (
    // Detail spans both rows on lg; the 1fr second row absorbs its extra height, so a tall detail never pushes the logs down.
    // Fit screens: the span list takes up to 60% of the height, and each panel scrolls inside its grid cell (relative: keeps sr-only text inside the scroller).
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_400px] lg:grid-rows-[auto_1fr] items-start fit:min-h-0 fit:flex-1 fit:grid-rows-[fit-content(60%)_minmax(0,1fr)] fit:gap-3">
      <section className="rounded-lg border border-black/10 dark:border-white/10 min-w-0 fit:relative fit:max-h-full fit:overflow-auto">
        <h2 className="px-3 py-2 text-sm font-medium border-b border-black/10 dark:border-white/10">{t.waterfall}</h2>
        <ul>
          {spans.map((s) => {
            const isError = s.StatusCode === "Error";
            return (
              <li key={s.SpanId}>
                <button
                  type="button"
                  onClick={() => setSelectedId(s.SpanId)}
                  aria-pressed={s.SpanId === selectedId}
                  className={`w-full grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)_1.75rem_4.5rem] sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_2.5rem_5rem] items-center gap-2 px-3 py-1 text-left text-xs hover:bg-black/5 dark:hover:bg-white/5 ${
                    s.SpanId === selectedId ? "bg-sky-500/10" : ""
                  }`}
                >
                  <span className="truncate" style={{ paddingLeft: `${s.depth * 12}px` }} title={`${s.SpanName}\n${s.ServiceName}${s.Instance ? ` (${s.Instance})` : ""}`}>
                    <span
                      className={`inline-block size-2 rounded-sm mr-1.5 ${serviceColor(services, s.ServiceName)}`}
                    />
                    {isError && (
                      <>
                        <span
                          className="text-red-600 dark:text-red-400 font-bold mr-1"
                          title={t.error}
                          aria-hidden="true"
                        >
                          !
                        </span>
                        <span className="sr-only">{t.error} </span>
                      </>
                    )}
                    {s.SpanName}
                  </span>
                  <span className="relative h-3 bg-black/5 dark:bg-white/5 rounded-sm">
                    <span
                      className={`absolute inset-y-0 rounded-sm ${serviceColor(services, s.ServiceName)} ${
                        isError ? "ring-2 ring-red-500" : ""
                      }`}
                      style={{ left: pct(s.StartNs), width: pct(s.Duration), minWidth: 2 }}
                    />
                  </span>
                  <LogBadge stats={logStats.get(s.SpanId)} label={t.logCount} num={num} />
                  <span className="text-right tabular-nums">{ms.format(s.Duration / 1e6)}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </section>
      <section className="rounded-lg border border-black/10 dark:border-white/10 p-3 text-sm min-w-0 lg:sticky lg:top-4 lg:col-start-2 lg:row-span-2 lg:row-start-1 fit:max-h-full fit:overflow-auto">
        {selected ? (
          <SpanDetail span={selected} t={t} locale={locale} ms={ms} />
        ) : (
          <p className="opacity-60">{t.selectSpan}</p>
        )}
      </section>
      <div className="min-w-0 lg:col-start-1 fit:relative fit:max-h-full fit:overflow-auto">
        <TraceLogs
          logs={logs}
          logLimit={logLimit}
          startMs={startMs}
          spanNames={new Map(spans.map((s) => [s.SpanId, s.SpanName]))}
          selectedId={selectedId}
          onSelect={setSelectedId}
          logsHref={logsHref}
          t={t}
          locale={locale}
        />
      </div>
    </div>
  );
}

// Count of a span's logs, colored by its worst level so warnings and errors stand out.
function LogBadge({
  stats,
  label,
  num,
}: {
  stats?: { n: number; max: number };
  label: string;
  num: Intl.NumberFormat;
}) {
  if (!stats) return <span />;
  const color =
    stats.max >= minSeverity.error
      ? levelClass.error
      : stats.max >= minSeverity.warn
        ? levelClass.warn
        : "bg-black/5 dark:bg-white/10";
  const text = label.replace("{n}", num.format(stats.n));
  return (
    <span title={text} className={`justify-self-end rounded px-1 tabular-nums font-medium ${color}`}>
      <span aria-hidden="true">{num.format(stats.n)}</span>
      <span className="sr-only">{text}</span>
    </span>
  );
}

function SpanDetail({
  span,
  t,
  locale,
  ms,
}: {
  span: Span;
  t: Dictionary["trace"];
  locale: Locale;
  ms: Intl.NumberFormat;
}) {
  const sql = span.SpanAttributes["db.statement"] || span.SpanAttributes["db.query.text"];
  const time = new Intl.DateTimeFormat(locale, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    fractionalSecondDigits: 3,
  });
  const facts: [string, ReactNode][] = [
    [
      t.service,
      <Link key="s" href={serviceHref(locale, span.ServiceName, span.Instance)} className="text-sky-600 dark:text-sky-400 hover:underline">
        {span.ServiceName}
      </Link>,
    ],
    [t.instance, span.Instance || t.none],
    [t.kind, t.spanKinds[span.SpanKind as keyof typeof t.spanKinds] ?? span.SpanKind],
    [t.duration, ms.format(span.Duration / 1e6)],
    [t.startOffset, ms.format(span.StartNs / 1e6)],
    [t.status, t.statusCodes[span.StatusCode as keyof typeof t.statusCodes] ?? span.StatusCode],
  ];

  return (
    <div className="space-y-4">
      <h2 className="font-medium break-all">{span.SpanName}</h2>
      <KeyValues entries={facts} />
      {span.StatusMessage && (
        <Block title={t.statusMessage}>
          <p className="text-red-600 dark:text-red-400 break-all">{span.StatusMessage}</p>
        </Block>
      )}
      {sql && (
        <Block title={t.sql}>
          <pre className="font-mono text-xs whitespace-pre-wrap break-all rounded bg-black/5 dark:bg-white/5 p-2">
            <Sql text={sql} />
          </pre>
        </Block>
      )}
      {span.EventNames.length > 0 && (
        <Block title={t.events}>
          <ul className="space-y-3">
            {span.EventNames.map((name, i) => {
              const { "exception.message": message, "exception.stacktrace": stack, ...rest } = span.EventAttrs[i] ?? {};
              return (
                <li key={i} className="space-y-1">
                  <p className="text-xs">
                    <span
                      className={name === "exception" ? "text-red-600 dark:text-red-400 font-medium" : "font-medium"}
                    >
                      {name}
                    </span>{" "}
                    <span className="opacity-60 tabular-nums">{time.format(span.EventTimesMs[i])}</span>
                  </p>
                  {message && <p className="text-xs break-all">{message}</p>}
                  {stack && (
                    <pre className="font-mono text-[11px] leading-snug max-h-64 overflow-auto rounded bg-black/5 dark:bg-white/5 p-2">
                      {stack}
                    </pre>
                  )}
                  <KeyValues entries={Object.entries(rest)} />
                </li>
              );
            })}
          </ul>
        </Block>
      )}
      <Block title={t.spanAttributes}>
        <KeyValues entries={Object.entries(span.SpanAttributes)} />
      </Block>
      <Block title={t.resourceAttributes}>
        <KeyValues entries={Object.entries(span.ResourceAttributes)} />
      </Block>
    </div>
  );
}

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="space-y-1">
      <h3 className="text-xs font-medium opacity-60">{title}</h3>
      {children}
    </div>
  );
}

function KeyValues({ entries }: { entries: [string, ReactNode][] }) {
  if (entries.length === 0) return null;
  return (
    <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-2 gap-y-0.5 text-xs">
      {entries.map(([k, v]) => (
        <div key={k} className="contents">
          <dt className="opacity-60 break-all">{k}</dt>
          <dd className="font-mono break-all">{v}</dd>
        </div>
      ))}
    </dl>
  );
}

const SQL_KEYWORDS =
  /\b(select|from|where|and|or|not|in|is|null|like|between|join|left|right|inner|outer|on|as|group|order|by|having|limit|offset|insert|into|values|update|set|delete|distinct|union|all|case|when|then|else|end|asc|desc|returning)\b/gi;

// Minimal keyword highlighting; splitting on a capture group puts keywords at odd indexes.
function Sql({ text }: { text: string }) {
  return text.split(SQL_KEYWORDS).map((part, i) =>
    i % 2 ? (
      <span key={i} className="text-sky-700 dark:text-sky-300 font-semibold">
        {part}
      </span>
    ) : (
      part
    ),
  );
}
