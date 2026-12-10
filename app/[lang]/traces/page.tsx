import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import WindowPicker from "@/components/window-picker";
import { query } from "@/lib/clickhouse";
import { formatMs } from "@/lib/calls";
import { scopeWhere } from "@/lib/scope";
import {
  cursorOf, parseTraceParams, STATUSES, TRACE_LIMITS, TRACE_PAGE, TRACE_SORTS, traceIdOf, traceListSql, traceRanges, traceSearch,
  traceWhere, type TraceParams,
} from "@/lib/traces";
import { setWindow, windowParams, windowWhere } from "@/lib/time-window";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import { scopedHref } from "../_shell/scope-url";
import { nowSeconds } from "@/lib/clock";

type T = Dictionary["traces"];

export async function generateMetadata(): Promise<Metadata> {
  const { traces, common } = await getDictionary();
  return { title: `${traces.title} · ${common.appName}` };
}

// Explicit type: the generated route types only learn this route on the next `next dev`/`next build`.
export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.traces;
  const base = `/${locale}/traces`;
  return (
    // PC screens (the `fit` variant): one screen with no page scroll. Title, filters and summary keep their natural
    // height; the result table takes the rest and scrolls inside under a sticky header, paging stays below it.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <Suspense fallback={<h1 className="text-xl font-semibold fit:text-lg">{t.title}</h1>}>
        {searchParams.then(async (sp) => {
          // A trace id typed into the search box opens that trace.
          const id = traceIdOf(sp.trace);
          if (id) redirect(`${base}/${id}`);
          const p = parseTraceParams(sp, await nowSeconds());
          const key = traceSearch(p);
          return (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                <h1 className="text-xl font-semibold fit:text-lg">{t.title}</h1>
                <p className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="opacity-70">{t.scope}:</span>
                  {p.service ? (
                    <>
                      <span className="rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 font-medium dark:border-sky-700 dark:bg-sky-950/40">{p.service}</span>
                      {p.instances.map((i) => (
                        <span key={i} className="rounded-full border border-black/15 px-2 py-0.5 font-mono dark:border-white/20">{i}</span>
                      ))}
                      <Link href={`${base}${traceSearch(p, { service: undefined, instances: [], before: undefined })}`} className="text-sky-600 hover:underline dark:text-sky-400">
                        {t.clearScope}
                      </Link>
                    </>
                  ) : (
                    <span>{t.allServices}</span>
                  )}
                </p>
                <div className="ml-auto">
                  <WindowPicker w={p.w} limits={TRACE_LIMITS} locale={locale} t={dict.time} />
                </div>
              </div>
              <Suspense key={`f${key}`} fallback={<div className="h-16 shrink-0 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <Filters p={p} locale={locale} t={t} />
              </Suspense>
              <Suspense key={`r${key}`} fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <Results p={p} locale={locale} t={t} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

const field = "rounded border border-black/15 bg-background px-2 py-1 text-sm dark:border-white/20";
const label = "flex flex-col gap-1 text-xs";

// Plain GET form: the search lives in the URL. The paging cursor is not carried, so a new search starts at the newest.
async function Filters({ p, locale, t }: { p: TraceParams; locale: Locale; t: T }) {
  // Endpoint choices: the busiest entry span names in the current scope and range.
  const scope = scopeWhere(p);
  const endpoints = await query<{ name: string; services: string }>(
    `SELECT SpanName AS name, arrayStringConcat(groupUniqArray(3)(ServiceName), ', ') AS services
     FROM otel_traces WHERE ${windowWhere(p.w, "Timestamp")} AND SpanKind = 'Server'${scope.sql}
     GROUP BY name ORDER BY count() DESC LIMIT 100`,
    { ...windowParams(p.w), ...scope.params },
  );
  if (p.endpoint && !endpoints.some((e) => e.name === p.endpoint)) endpoints.unshift({ name: p.endpoint, services: "" });
  return (
    <form action={`/${locale}/traces`} method="get" role="search" aria-label={t.filters} className="flex shrink-0 flex-wrap items-end gap-2">
      {p.service && <input type="hidden" name="service" value={p.service} />}
      {p.instances.map((i) => <input key={i} type="hidden" name="instance" value={i} />)}
      {/* An absolute window stays for a new search; the range select is hidden meanwhile (the picker's Clear brings it back). */}
      {[...setWindow(new URLSearchParams(p.w.absolute ? { range: p.range } : {}), p.w)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <label className={label}>
        <span className="opacity-70">{t.traceId}</span>
        <input name="trace" placeholder={t.traceIdPlaceholder} maxLength={32} pattern="[0-9a-fA-F]{32}" spellCheck={false} className={`${field} w-72 font-mono`} />
      </label>
      {!p.w.absolute && (
        <label className={label}>
          <span className="opacity-70">{t.range}</span>
          <select name="range" defaultValue={p.range} className={field}>
            {traceRanges.map((r) => <option key={r} value={r}>{t.ranges[r]}</option>)}
          </select>
        </label>
      )}
      <label className={`${label} min-w-0`}>
        <span className="opacity-70">{t.endpoint}</span>
        <select name="endpoint" defaultValue={p.endpoint ?? ""} className={`${field} max-w-72`}>
          <option value="">{t.anyEndpoint}</option>
          {endpoints.map((e) => (
            <option key={e.name} value={e.name}>{p.service || !e.services ? e.name : `${e.name} (${e.services})`}</option>
          ))}
        </select>
      </label>
      <fieldset className={label}>
        <legend className="mb-1 opacity-70">{t.duration}</legend>
        <span className="flex items-center gap-1">
          <input type="number" name="min" min={0} step="any" defaultValue={p.min} placeholder={t.min} aria-label={`${t.duration} ${t.min}`} className={`${field} w-20`} />
          –
          <input type="number" name="max" min={0} step="any" defaultValue={p.max} placeholder={t.max} aria-label={`${t.duration} ${t.max}`} className={`${field} w-20`} />
        </span>
      </fieldset>
      <label className={label}>
        <span className="opacity-70">{t.status}</span>
        <select name="status" defaultValue={p.status} className={field}>
          {STATUSES.map((s) => <option key={s} value={s}>{t.statuses[s]}</option>)}
        </select>
      </label>
      <label className={label}>
        <span className="opacity-70">{t.http}</span>
        <input name="http" defaultValue={p.http} placeholder={t.httpPlaceholder} maxLength={3} pattern="[1-5]([0-9]{2}|[xX]{2})" className={`${field} w-24`} />
      </label>
      <fieldset className={label}>
        <legend className="mb-1 opacity-70">{t.attr}</legend>
        <span className="flex items-center gap-1">
          <input name="attr" defaultValue={p.attr} placeholder={t.attrKey} aria-label={`${t.attr} ${t.attrKey}`} maxLength={100} className={`${field} w-32 font-mono`} />
          =
          <input name="val" defaultValue={p.val} placeholder={t.attrValue} aria-label={`${t.attr} ${t.attrValue}`} maxLength={200} className={`${field} w-32 font-mono`} />
        </span>
      </fieldset>
      <label className={label}>
        <span className="opacity-70">{t.sort}</span>
        <select name="sort" defaultValue={p.sort} className={field}>
          {TRACE_SORTS.map((s) => <option key={s} value={s}>{t.sorts[s]}</option>)}
        </select>
      </label>
      <button type="submit" className="rounded bg-foreground px-3 py-1 text-sm font-medium text-background hover:opacity-90">{t.apply}</button>
      <Link href={scopedHref(locale, "traces", p)} className="py-1 text-sm opacity-70 hover:opacity-100">
        {t.reset}
      </Link>
    </form>
  );
}

type Row = { ns: string; traceId: string; spanId: string; service: string; instance: string; endpoint: string; method: string; code: number; ms: number; err: number };
type Summary = { n: number; e: number; q: [number, number]; max: number };

async function Results({ p, locale, t }: { p: TraceParams; locale: Locale; t: T }) {
  const list = traceListSql(p);
  const where = traceWhere(p);
  const [rows, [s]] = await Promise.all([
    query<Row>(list.sql, list.params),
    // The whole matched set in the range (not just this page).
    query<Summary>(
      `SELECT count() AS n, countIf(StatusCode = 'Error') AS e, quantiles(0.5, 0.95)(Duration / 1e6) AS q, max(Duration) / 1e6 AS max
       FROM otel_traces WHERE ${where.sql}`,
      where.params,
    ),
  ]);
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border border-black/10 p-8 text-center dark:border-white/10">
        <p className="font-medium">{t.empty}</p>
        <p className="text-sm opacity-60">{t.emptyHint}</p>
        {p.before && <Link href={`/${locale}/traces${traceSearch(p, { before: undefined })}`} className="mt-2 inline-block text-sm text-sky-700 hover:underline dark:text-sky-400">{t.newest}</Link>}
      </div>
    );
  }
  const page = rows.slice(0, TRACE_PAGE);
  const next = p.sort === "newest" && rows.length > TRACE_PAGE ? cursorOf(page[page.length - 1]) : undefined;
  const int = new Intl.NumberFormat(locale);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const ms = (v: number) => formatMs(v, locale);
  const when = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const base = `/${locale}/traces`;
  const th = "px-3 py-2 font-medium whitespace-nowrap";
  const td = "px-3 py-2 whitespace-nowrap";
  const codeColor = (c: number) =>
    c >= 500 ? "text-red-700 dark:text-red-400" : c >= 400 ? "text-amber-700 dark:text-amber-400" : "";
  const link = "text-sm text-sky-700 hover:underline dark:text-sky-400";

  return (
    <section className="space-y-3 fit:flex fit:min-h-0 fit:flex-1 fit:flex-col fit:gap-2 fit:space-y-0">
      <p className="shrink-0 text-sm tabular-nums">
        {t.summary
          .replace("{n}", int.format(s.n))
          .replace("{e}", int.format(s.e))
          .replace("{rate}", pct.format(s.n ? s.e / s.n : 0))
          .replace("{p50}", ms(s.q[0]))
          .replace("{p95}", ms(s.q[1]))
          .replace("{max}", ms(s.max))}
      </p>
      <div className="overflow-x-auto rounded-lg border border-black/10 fit:min-h-0 fit:overflow-auto dark:border-white/10">
        <table aria-label={t.title} className="w-full text-sm">
          <thead className="bg-background fit:sticky fit:top-0 fit:z-10">
            <tr className="bg-black/5 dark:bg-white/5">
              <th className={`${th} text-left`}>{t.cols.time}</th>
              <th className={`${th} text-left`}>{t.cols.service}</th>
              <th className={`${th} text-left`}>{t.cols.instance}</th>
              <th className={`${th} text-left`}>{t.cols.endpoint}</th>
              <th className={`${th} text-left`}>{t.cols.status}</th>
              <th className={`${th} text-right`}>{t.cols.duration}</th>
            </tr>
          </thead>
          <tbody>
            {page.map((r) => (
              <tr key={`${r.traceId}${r.spanId}`} className="border-t border-black/10 hover:bg-black/[.03] dark:border-white/10 dark:hover:bg-white/[.04]">
                <td className={`${td} tabular-nums`}>{when.format(Number(r.ns.slice(0, -6)))}</td>
                <td className={td}>{r.service}</td>
                <td className={`${td} font-mono text-xs`}>{r.instance}</td>
                <td className="px-3 py-2">
                  <Link href={`${base}/${r.traceId}`} className="font-mono text-xs wrap-anywhere text-sky-700 hover:underline dark:text-sky-400">
                    {r.endpoint}
                  </Link>
                </td>
                <td className={`${td} font-mono text-xs`}>
                  {r.method} <span className={codeColor(r.code)}>{r.code || ""}</span>
                  {r.err ? (
                    <span className="ml-2 rounded bg-red-100 px-1.5 py-0.5 font-sans font-medium text-red-800 dark:bg-red-900/40 dark:text-red-300">{t.error}</span>
                  ) : null}
                </td>
                <td className={`${td} text-right font-medium tabular-nums`}>{ms(r.ms)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <nav className="flex shrink-0 justify-between">
        {p.before ? <Link href={`${base}${traceSearch(p, { before: undefined })}`} className={link}>{t.newest}</Link> : <span />}
        {next && <Link href={`${base}${traceSearch(p, { before: next })}`} className={link}>{t.older}</Link>}
        {p.sort === "slowest" && rows.length > TRACE_PAGE && <span className="text-xs opacity-60">{t.capped.replace("{n}", String(TRACE_PAGE))}</span>}
      </nav>
    </section>
  );
}
