import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { query } from "@/lib/clickhouse";
import { INSTANCE_COL } from "@/lib/scope";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { buildTree, serviceColor, serviceHref, type Span, type TraceLog } from "./tree";
import Waterfall from "./waterfall";

// The trace_id_ts lookup narrows the Timestamp range so the main table scan stays small.
const SPANS_SQL = `
WITH (SELECT (min(Start), max(End)) FROM otel_traces_trace_id_ts WHERE TraceId = {id:String}) AS b
SELECT SpanId, ParentSpanId, ServiceName, ${INSTANCE_COL} AS Instance, SpanName, SpanKind, StatusCode, StatusMessage, Duration,
  toUnixTimestamp64Micro(Timestamp) / 1000 AS StartMs, -- fractional ms so log offsets line up
  toUnixTimestamp64Nano(Timestamp) - min(toUnixTimestamp64Nano(Timestamp)) OVER () AS StartNs,
  SpanAttributes, ResourceAttributes,
  Events.Name AS EventNames,
  arrayMap(x -> toUnixTimestamp64Milli(x), Events.Timestamp) AS EventTimesMs,
  Events.Attributes AS EventAttrs
FROM otel_traces
WHERE TraceId = {id:String}
  AND Timestamp BETWEEN b.1 - INTERVAL 1 MINUTE AND b.2 + INTERVAL 1 MINUTE`;

// Logs can trail the last span slightly (async appenders), hence the margin.
const LOG_LIMIT = 1000;
const LOGS_SQL = `
SELECT toUnixTimestamp64Micro(Timestamp) / 1000 AS ms, SpanId, SeverityNumber, ServiceName, ${INSTANCE_COL} AS Instance, Body
FROM otel_logs
WHERE TraceId = {id:String}
  AND Timestamp BETWEEN fromUnixTimestamp64Milli({from:Int64}) - INTERVAL 1 MINUTE
                    AND fromUnixTimestamp64Milli({to:Int64}) + INTERVAL 1 MINUTE
ORDER BY Timestamp
LIMIT ${LOG_LIMIT}`;

export async function generateMetadata(): Promise<Metadata> {
  const { trace, common } = await getDictionary();
  return { title: `${trace.title} · ${common.appName}` };
}

export default async function Page({ params }: PageProps<"/[lang]/traces/[traceId]">) {
  const { trace: t, common } = await getDictionary();
  const locale = await getLocale();
  return (
    // PC screens (the `fit` variant): the span list, span detail and logs scroll inside their panels, not the page.
    <div data-fit-screen className="flex flex-col gap-6 fit:h-full fit:gap-3">
      <h1 className="text-xl font-semibold">{t.title}</h1>
      <Suspense fallback={<p className="text-sm opacity-60">{common.loading}</p>}>
        <TraceView params={params} t={t} locale={locale} />
      </Suspense>
    </div>
  );
}

async function TraceView({
  params,
  t,
  locale,
}: {
  params: PageProps<"/[lang]/traces/[traceId]">["params"];
  t: Dictionary["trace"];
  locale: Locale;
}) {
  const { traceId } = await params;
  if (!/^[0-9a-f]{32}$/i.test(traceId)) notFound();
  const id = traceId.toLowerCase();

  const spans = buildTree(await query<Span>(SPANS_SQL, { id }));
  if (spans.length === 0) {
    return (
      <div className="rounded-lg border border-black/10 dark:border-white/10 p-8 text-center space-y-2">
        <p className="font-medium">{t.notFound}</p>
        <p className="text-sm opacity-60">{t.notFoundHint}</p>
        <Link href={`/${locale}`} className="inline-block text-sm text-sky-600 dark:text-sky-400 hover:underline">
          {t.backHome}
        </Link>
      </div>
    );
  }

  const root = spans[0];
  const services = [...new Set(spans.map((s) => s.ServiceName))];
  // One chip per service instance involved, in call order.
  const scopes = [...new Map(spans.map((s) => [`${s.ServiceName}\0${s.Instance}`, s])).values()];
  const totalNs = Math.max(...spans.map((s) => s.StartNs + s.Duration));
  const startMs = Math.min(...spans.map((s) => s.StartMs));
  const logs = await query<TraceLog>(LOGS_SQL, {
    id,
    from: Math.floor(startMs),
    to: Math.ceil(startMs + totalNs / 1e6),
  });
  const errors = spans.filter((s) => s.StatusCode === "Error").length;
  const num = new Intl.NumberFormat(locale);
  const ms = new Intl.NumberFormat(locale, { style: "unit", unit: "millisecond", maximumFractionDigits: 2 });
  const start = new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "medium" }).format(root.StartMs);

  const stats: [string, React.ReactNode][] = [
    [t.rootSpan, root.SpanName],
    [
      t.rootService,
      <Link key="s" href={serviceHref(locale, root.ServiceName, root.Instance)} title={root.Instance || undefined} className="hover:underline">
        {root.ServiceName}
        {root.Instance && <span className="block truncate font-mono text-xs font-normal opacity-60">{root.Instance}</span>}
      </Link>,
    ],
    [t.totalDuration, ms.format(totalNs / 1e6)],
    [t.spanCount, num.format(spans.length)],
    [t.errors, <span key="e" className={errors ? "text-red-600 dark:text-red-400" : ""}>{num.format(errors)}</span>],
    [t.startTime, start],
  ];

  return (
    <div className="flex flex-col gap-6 fit:min-h-0 fit:flex-1 fit:gap-3">
      <p className="font-mono text-xs opacity-60">
        {t.traceId}: {id}
      </p>
      <dl className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        {stats.map(([label, value]) => (
          <div key={label} className="rounded-lg border border-black/10 dark:border-white/10 p-3 min-w-0">
            <dt className="text-xs opacity-60">{label}</dt>
            <dd className="font-medium truncate" title={typeof value === "string" ? value : undefined}>
              {value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-3 text-sm">
        <span className="opacity-60">{t.services}</span>
        {scopes.map((s) => (
          <Link
            key={`${s.ServiceName}\0${s.Instance}`}
            href={serviceHref(locale, s.ServiceName, s.Instance)}
            className="inline-flex items-center gap-1.5 hover:underline"
          >
            <span className={`size-2.5 rounded-sm ${serviceColor(services, s.ServiceName)}`} />
            {s.ServiceName}
            {s.Instance && <span className="font-mono text-xs opacity-60">({s.Instance})</span>}
          </Link>
        ))}
      </div>
      <Waterfall
        spans={spans}
        services={services}
        totalNs={totalNs}
        logs={logs}
        logLimit={LOG_LIMIT}
        startMs={startMs}
        logsHref={`/${locale}/logs?traceId=${id}&range=24h`}
        t={t}
        locale={locale}
      />
    </div>
  );
}
