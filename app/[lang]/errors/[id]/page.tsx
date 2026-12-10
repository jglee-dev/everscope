import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel from "@/components/fit-panel";
import LineChart from "@/app/[lang]/services/[service]/_charts/line-chart";
import { query } from "@/lib/clickhouse";
import { scopeWhere } from "@/lib/scope";
import { RAW_TTL_SECONDS } from "@/lib/rollups";
import { BUCKETS, bucketSql, denseBuckets, errorSearch, errorStep, isGroupId, occurrencesSql, parseErrorParams, relativeTime, type ErrorParams } from "@/lib/errors";
import { setWindow, startSql, windowParams, windowStart, windowWhere } from "@/lib/time-window";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import { NewBadge, RangeNav, ScopeChips, ServiceDot } from "../parts";
import { nowSeconds } from "@/lib/clock";

type T = Dictionary["errors"];
type SP = Record<string, string | string[] | undefined>;

export async function generateMetadata(): Promise<Metadata> {
  const { errors, common } = await getDictionary();
  return { title: `${errors.title} · ${common.appName}` };
}

export default async function Page({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<SP> }) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.errors;
  return (
    // PC screens (the `fit` variant, >= 1280x760) get a one-screen layout with no page scroll; panels scroll inside:
    //   back link, scope, range
    //   type, message, location            | stats
    //   occurrences chart                  | by instance / version / span
    //   stack trace                        | recent occurrences
    // Smaller screens stack the same sections in DOM order and scroll as a normal page.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <Suspense fallback={<p className="text-sm opacity-60">{dict.common.loading}</p>}>
        {Promise.all([params, searchParams]).then(async ([{ id }, sp]) => {
          // q and sort are not used here; they are kept so the back link returns to the same list.
          const p = parseErrorParams(sp, await nowSeconds());
          const base = `/${locale}/errors/${id}`;
          return (
            <>
              {/* An absolute window does not change: nothing to refresh. */}
              {!p.w.absolute && <AutoRefresh seconds={30} />}
              <div className="flex flex-wrap items-start justify-between gap-3">
                {/* Capped: many scoped instances would otherwise push the panels off screen. */}
                <div className="flex min-w-0 flex-col gap-1 fit:max-h-14 fit:flex-row fit:flex-wrap fit:items-center fit:gap-x-4 fit:overflow-y-auto">
                  <Link href={`/${locale}/errors${errorSearch(p)}`} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
                    {t.back}
                  </Link>
                  <ScopeChips base={base} p={p} t={t} />
                </div>
                <RangeNav base={base} p={p} t={t} locale={locale} tt={dict.time} />
              </div>
              <Suspense key={errorSearch(p)} fallback={<div className="h-60 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <Detail id={id.toLowerCase()} p={p} locale={locale} t={t} zoom={dict.time.zoomHint} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

type Head = {
  service: string; type: string; message: string; location: string; src: string;
  n: number; traces: number; first: number; last: number; now: number; buckets: [number[], number[]];
};
type Recent = { ms: number; instance: string; version: string; SpanName: string; message: string; TraceId: string };
type Sample = { stack: string; status: string; message: string; attrs: Record<string, string> };

async function Detail({ id, p, locale, t, zoom }: { id: string; p: ErrorParams; locale: Locale; t: T; zoom: string }) {
  const notFound = (
    <div className="space-y-2 rounded-lg border border-black/10 p-8 text-center dark:border-white/10">
      <p className="font-medium">{t.notFound}</p>
      <p className="text-sm opacity-60">{t.notFoundHint}</p>
    </div>
  );
  if (!isGroupId(id)) return notFound;
  const step = errorStep(p);
  const scope = scopeWhere(p);
  // shortcut: each query re-scans the range (~50-250 ms each on the sample); materialize occurrences if spans grow large.
  const W = `WITH ${occurrencesSql(scope.sql, windowWhere(p.w, "Timestamp"))}`;
  // Whole raw retention (version history, first seen), whatever the window.
  const ALL = `WITH ${occurrencesSql(scope.sql)}`;
  const args = { ...scope.params, fp: id, ...windowParams(p.w) };
  const [[head], byInstance, byVersion, byEndpoint, recent, [sample], [firstAll]] = await Promise.all([
    query<Head>(
      `${W} SELECT any(service) AS service, argMax(type, ts) AS type, argMax(message, ts) AS message, any(location) AS location, any(src) AS src,
         count() AS n, uniqExact(TraceId) AS traces, toUnixTimestamp(min(ts)) AS first, toUnixTimestamp(max(ts)) AS last,
         toUnixTimestamp(now()) AS now, sumMap([toUInt8(${bucketSql(p.w)})], [toUInt32(1)]) AS buckets
       FROM occ WHERE fp = {fp:String} HAVING n > 0`,
      { ...args, step },
    ),
    query<{ key: string; n: number; last: number }>(
      `${W} SELECT instance AS key, count() AS n, toUnixTimestamp(max(ts)) AS last
       FROM occ WHERE fp = {fp:String} GROUP BY key ORDER BY n DESC LIMIT 20`,
      args,
    ),
    // Whole raw retention, newest first: the version where it first appeared stands out ("introduced in 1.5.0").
    query<{ key: string; n: number; first: number; last: number }>(
      `${ALL} SELECT version AS key, count() AS n, toUnixTimestamp(min(ts)) AS first, toUnixTimestamp(max(ts)) AS last
       FROM occ WHERE fp = {fp:String} GROUP BY key ORDER BY first DESC LIMIT 20`,
      { ...scope.params, fp: id, since: RAW_TTL_SECONDS },
    ),
    // Root span of each affected trace (any service); roots start before the error, hence the 10 min margin.
    query<{ span: string; root: string; n: number }>(
      `${W}, o AS (SELECT TraceId, SpanName FROM occ WHERE fp = {fp:String}),
         roots AS (SELECT TraceId, any(SpanName) AS root FROM otel_traces
           WHERE Timestamp >= toDateTime(${startSql(p.w)} - 600)${p.w.absolute ? " AND Timestamp < toDateTime({to:UInt32})" : ""} AND ParentSpanId = '' AND TraceId IN (SELECT TraceId FROM o) GROUP BY TraceId)
       SELECT o.SpanName AS span, roots.root AS root, count() AS n FROM o LEFT JOIN roots ON o.TraceId = roots.TraceId
       GROUP BY span, root ORDER BY n DESC LIMIT 20`,
      args,
    ),
    query<Recent>(
      `${W} SELECT toUnixTimestamp64Milli(ts) AS ms, instance, version, SpanName, message, TraceId
       FROM occ WHERE fp = {fp:String} ORDER BY ts DESC LIMIT 50`,
      args,
    ),
    query<Sample>(`${W} SELECT stack, status, message, attrs FROM occ WHERE fp = {fp:String} ORDER BY ts DESC LIMIT 1`, args),
    query<{ first: number }>(
      `${ALL} SELECT toUnixTimestamp(min(ts)) AS first FROM occ WHERE fp = {fp:String} HAVING count() > 0`,
      { ...scope.params, fp: id, since: RAW_TTL_SECONDS },
    ),
  ]);
  if (!head) return notFound;

  const now = head.now;
  const int = new Intl.NumberFormat(locale);
  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium", hourCycle: "h23" });
  const when = (s: number) => <span title={abs.format(s * 1000)}>{relativeTime(now - s, locale)}</span>;
  // As in bucketSql.
  const start = windowStart(p.w, now);
  const isNew = (firstAll?.first ?? head.first) >= start;
  const times = Array.from({ length: BUCKETS }, (_, i) => start + i * step);
  // The service page keeps an absolute window (relative ranges differ between the pages, so they are not carried).
  const svcHref = (instance?: string) => {
    const q = setWindow(new URLSearchParams(instance ? { instance } : {}), p.w).toString();
    return `/${locale}/services/${encodeURIComponent(head.service)}${q ? `?${q}` : ""}`;
  };
  const stat = (label: string, value: React.ReactNode) => (
    <div className="flex flex-col">
      <dt className="text-xs opacity-60">{label}</dt>
      <dd className="font-semibold tabular-nums">{value}</dd>
    </div>
  );

  return (
    <div className="grid grid-cols-1 gap-6 fit:min-h-0 fit:flex-1 fit:grid-cols-12 fit:grid-rows-[auto_clamp(11rem,30vh,20rem)_minmax(0,1fr)] fit:gap-3">
      {/* On fit screens the stats sit to the right of the title; long messages and locations are clipped (full text in title). */}
      <header className="flex min-w-0 flex-col gap-2 fit:col-span-12 fit:grid fit:grid-cols-[minmax(0,1fr)_auto] fit:gap-x-6 fit:gap-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="break-all text-xl font-semibold fit:text-lg">{head.type}</h1>
          {isNew && <NewBadge t={t} />}
        </div>
        {head.message && head.message !== head.type && (
          <p className="break-words fit:col-start-1 fit:line-clamp-2 fit:text-sm" title={head.message}>{head.message}</p>
        )}
        <p className="break-all font-mono text-xs opacity-60 fit:col-start-1 fit:truncate" title={head.location || undefined}>{head.location || t.noStack}</p>
        <dl className="mt-1 flex flex-wrap gap-x-8 gap-y-2 text-sm fit:col-start-2 fit:row-span-3 fit:row-start-1 fit:mt-0 fit:gap-x-6 fit:self-center">
          {stat(
            t.service,
            <Link href={svcHref()} className="flex items-center gap-1.5 text-sky-700 hover:underline dark:text-sky-400">
              <ServiceDot name={head.service} />
              {head.service}
            </Link>,
          )}
          {stat(t.occurrences, int.format(head.n))}
          {stat(t.traces, int.format(head.traces))}
          {stat(t.firstSeen, when(head.first))}
          {stat(t.lastSeen, when(head.last))}
        </dl>
      </header>

      <LineChart
        title={t.overTime}
        times={times}
        locale={locale}
        labels={{ avg: t.avg, max: t.max }}
        legend={false}
        zoom={zoom}
        // Fixed height on small screens (the default chart scales with width to ~400px); on fit screens it stretches to row 2.
        fill
        className="h-40 rounded-lg border border-black/10 px-3 py-2 dark:border-white/10 fit:col-span-7 fit:h-auto fit:min-h-0"
        series={[{ name: t.occurrences, className: "stroke-red-500 dark:stroke-red-400", values: denseBuckets(head.buckets[0], head.buckets[1]) }]}
      />

      <FitPanel className="grid gap-4 lg:grid-cols-3 fit:col-span-5 fit:flex fit:flex-col fit:gap-3">
        <Small
          title={t.byInstance}
          cols={[t.instance, t.occurrences, t.lastSeen]}
          rows={byInstance.map((r) => [
            <Link key="k" href={svcHref(r.key)} className="font-mono text-sky-700 hover:underline dark:text-sky-400">{r.key || t.unknown}</Link>,
            int.format(r.n),
            when(r.last),
          ])}
        />
        <Small
          title={t.byVersion}
          cols={[t.version, t.occurrences, t.firstSeen, t.lastSeen]}
          rows={byVersion.map((r) => [<span key="k" className="font-mono">{r.key || t.unknown}</span>, int.format(r.n), when(r.first), when(r.last)])}
        />
        <Small
          title={t.byEndpoint}
          cols={[t.span, t.rootSpan, t.occurrences]}
          left={2}
          rows={byEndpoint.map((r) => [
            <span key="k" className="font-mono">{r.span}</span>,
            <span key="r" className="font-mono opacity-70">{r.root || t.unknown}</span>,
            int.format(r.n),
          ])}
        />
      </FitPanel>

      {/* Nothing focusable inside, hence the label; on fit screens the panel scrolls instead of the <pre>. */}
      <FitPanel className="fit:col-span-5" label={t.stackTrace}>
      <section className="flex flex-col gap-2">
        <h2 className="font-medium">{t.stackTrace}</h2>
        {sample?.stack ? (
          <pre className="max-h-96 overflow-auto rounded-lg border border-black/10 bg-black/[.03] p-3 text-xs leading-relaxed dark:border-white/10 dark:bg-white/[.04] fit:max-h-none fit:overflow-visible fit:border-0 fit:bg-transparent fit:p-0 dark:fit:bg-transparent">
            {sample.stack}
          </pre>
        ) : (
          <div className="flex flex-col gap-2 rounded-lg border border-black/10 p-3 text-sm dark:border-white/10">
            <p className="opacity-70">{t.noStackStatus}</p>
            <p>
              <span className="opacity-60">{t.status}: </span>
              <span className="font-mono">{[sample?.status, sample?.message].filter(Boolean).join(" · ")}</span>
            </p>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-0.5 font-mono text-xs" aria-label={t.attributes}>
              {Object.entries(sample?.attrs ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="opacity-60">{k}</dt>
                  <dd className="break-all">{v}</dd>
                </div>
              ))}
            </dl>
          </div>
        )}
      </section>
      </FitPanel>

      <FitPanel className="fit:col-span-7">
      <section className="flex flex-col gap-2">
        <h2 className="font-medium">{t.recent}</h2>
        {/* Fit: the panel scrolls both ways, so the sideways scrollbar is not hidden below 50 rows. */}
        <div className="overflow-x-auto rounded-lg fit:w-max fit:min-w-full fit:overflow-visible border border-black/10 dark:border-white/10">
          <table className="w-full text-sm">
            <thead className="bg-black/5 dark:bg-white/5">
              <tr className="text-left">
                {[t.time, t.instance, t.version, t.span, t.message].map((c, i) => (
                  <th key={i} className="whitespace-nowrap px-3 py-2 font-medium">{c}</th>
                ))}
                <th className="px-3 py-2"><span className="sr-only">{t.trace}</span></th>
              </tr>
            </thead>
            <tbody>
              {recent.map((r, i) => (
                <tr key={i} className="border-t border-black/10 hover:bg-black/[.03] dark:border-white/10 dark:hover:bg-white/[.04]">
                  <td className="whitespace-nowrap px-3 py-1.5 tabular-nums">{abs.format(r.ms)}</td>
                  <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs">{r.instance || t.unknown}</td>
                  <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs">{r.version || t.unknown}</td>
                  <td className="whitespace-nowrap px-3 py-1.5 font-mono text-xs">{r.SpanName}</td>
                  <td className="max-w-md truncate px-3 py-1.5" title={r.message}>{r.message}</td>
                  <td className="whitespace-nowrap px-3 py-1.5">
                    <Link href={`/${locale}/traces/${r.TraceId}`} aria-label={`${t.openTrace} ${r.TraceId}`} className="text-sky-700 hover:underline dark:text-sky-400">{t.openTrace}</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </FitPanel>
    </div>
  );
}

/** Breakdown table: the first `left` columns are labels, the rest numbers. */
function Small({ title, cols, rows, left = 1 }: { title: string; cols: string[]; rows: React.ReactNode[][]; left?: number }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className="font-medium">{title}</h2>
      <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10">
        <table className="w-full text-sm">
          <thead className="bg-black/5 dark:bg-white/5">
            <tr>
              {cols.map((c, i) => (
                <th key={c} className={`whitespace-nowrap px-3 py-2 font-medium ${i < left ? "text-left" : "text-right"}`}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r, j) => (
              <tr key={j} className="border-t border-black/10 dark:border-white/10">
                {r.map((cell, i) => (
                  <td key={i} className={`whitespace-nowrap px-3 py-1.5 ${i < left ? "" : "text-right tabular-nums"}`}>{cell}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
