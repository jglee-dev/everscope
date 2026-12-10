import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel, { FIT_FIRST } from "@/components/fit-panel";
import { query } from "@/lib/clickhouse";
import { setWindow } from "@/lib/time-window";
import { callSearch, callSource, detailSql, formatMs, groupSql, oneGroup, parseCallParams, type CallParams } from "@/lib/calls";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import LineChart from "../../services/[service]/_charts/line-chart";
import { chip, errText, RangeNav, ScopeLine, StatusClasses, tableBox, td, th, type T } from "../ui";
import { nowSeconds } from "@/lib/clock";

export async function generateMetadata(): Promise<Metadata> {
  const { calls, common } = await getDictionary();
  return { title: `${calls.detailTitle} · ${common.appName}` };
}

export default async function Page({ params, searchParams }: PageProps<"/[lang]/calls/[id]">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.calls;
  return (
    // PC screens (the `fit` variant, >= 1280x760) get a one-screen grid with no page scroll; panels scroll inside:
    //   title, range | scope | statement + stats | charts (calls, p95)
    //   by instance over callers | slowest samples
    // Smaller screens stack the same sections in DOM order and scroll as a normal page.
    <div
      data-fit-screen
      className="grid grid-cols-1 gap-4 fit:h-full fit:grid-cols-12 fit:grid-rows-[auto_auto_auto_clamp(9rem,22vh,16rem)_minmax(0,1fr)] fit:gap-3"
    >
      <Suspense fallback={<h1 className="text-xl font-semibold fit:col-span-12">{t.detailTitle}</h1>}>
        {Promise.all([params, searchParams]).then(async ([{ id }, sp]) => {
          const p = parseCallParams(sp, await nowSeconds());
          const base = `/${locale}/calls/${id}`;
          return (
            <>
              {/* An absolute window does not change: nothing to refresh. */}
              {!p.w.absolute && <AutoRefresh seconds={30} />}
              <div className="flex flex-wrap items-center justify-between gap-3 fit:col-span-12 fit:row-start-1">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <h1 className="text-xl font-semibold">{t.detailTitle}</h1>
                  <Link href={`/${locale}/calls${callSearch(p)}`} className="text-sm text-sky-600 hover:underline dark:text-sky-400">
                    {t.back}
                  </Link>
                </div>
                <RangeNav p={p} base={base} t={t} locale={locale} tt={dict.time} />
              </div>
              <div className="fit:col-span-12 fit:row-start-2">
                <ScopeLine p={p} base={base} t={t} />
              </div>
              <Suspense key={callSearch(p)} fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 fit:col-span-12 fit:row-start-3 dark:bg-white/10" />}>
                <Detail id={id} p={p} locale={locale} t={t} zoom={dict.time.zoomHint} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

type Head = {
  service: string; label: string; sys: string; op: string; tbl: string; method: string; host: string; path: string;
  n: number; total: number; avg: number; p95: number; max: number; errors: number; c2: number; c3: number; c4: number; c5: number;
};
type Bucket = { t: number; n: number; p95: number };
type Inst = { instance: string; n: number; total: number; avg: number; p95: number; max: number; errors: number };
type Caller = { service: string; name: string; n: number; total: number; avg: number; errors: number };
type Sample = { time: number; ms: number; instance: string; raw: string; status: string; code: number; traceId: string };

async function Detail({ id, p, locale, t, zoom }: { id: string; p: CallParams; locale: Locale; t: T; zoom: string }) {
  const src = callSource(p, true);
  const g = oneGroup(src.sql);
  const q = detailSql(g, p.w);
  const bind = { ...src.params, id };
  // Timed on the sample (1h / 24h): head+chart+instances 25-130ms, callers 75-300ms, samples 30-75ms.
  const [[head], chart, instances, callers, samples] = await Promise.all([
    query<Head>(groupSql(g), bind),
    query<Bucket>(q.chart, bind),
    query<Inst>(q.instances, bind),
    query<Caller>(q.callers, bind),
    query<Sample>(q.samples, bind),
  ]);
  if (!head) return <p className="py-8 text-center text-sm opacity-60 fit:col-span-12 fit:row-start-3">{t.notFound}</p>;

  const int = new Intl.NumberFormat(locale);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const ms = (v: number) => formatMs(v, locale);
  const when = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const errCell = (e: number, n: number) => (
    <td className={`${td} ${e > 0 ? errText : ""}`}>
      {int.format(e)} <span className="text-xs opacity-80">({pct.format(n ? e / n : 0)})</span>
    </td>
  );
  // The service page keeps an absolute window (relative ranges differ between the pages, so they are not carried).
  const svcHref = (instance?: string) => {
    const q = setWindow(new URLSearchParams(instance ? { instance } : {}), p.w).toString();
    return `/${locale}/services/${encodeURIComponent(head.service)}${q ? `?${q}` : ""}`;
  };
  const times = chart.map((r) => r.t);
  const labels = { avg: t.avg, max: t.max };
  // Fixed height on small screens; on fit screens the chart stretches to its grid row.
  const CHART = "h-56 rounded-lg border border-black/10 p-4 dark:border-white/10 fit:h-auto fit:min-h-0 fit:px-3 fit:py-2";

  return (
    <>
      <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-black/10 p-4 dark:border-white/10 fit:col-span-12 fit:row-start-3 fit:gap-1 fit:px-3 fit:py-2">
        {/* A long SQL statement scrolls inside (focusable so keyboard users can scroll it); capped lower on fit screens. */}
        <pre tabIndex={0} className="max-h-48 overflow-auto font-mono text-sm whitespace-pre-wrap wrap-anywhere fit:max-h-20 fit:text-xs">
          {p.kind === "sql" ? head.label : <><b>{head.method}</b> {head.host}{head.path}</>}
        </pre>
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Link href={svcHref()} className="font-medium hover:underline">
            {head.service}
          </Link>
          {p.kind === "sql"
            ? [head.sys, head.op, head.tbl].filter(Boolean).map((c, i) => <span key={i} className={chip}>{c}</span>)
            : <StatusClasses r={head} />}
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
          {([
            [t.calls, int.format(head.n)],
            [t.cols.total, ms(head.total)],
            [t.avg, ms(head.avg)],
            [t.cols.p95, ms(head.p95)],
            [t.max, ms(head.max)],
            [t.cols.errors, `${int.format(head.errors)} (${pct.format(head.errors / head.n)})`],
          ] as const).map(([k, v]) => (
            <div key={k} className="flex gap-1.5">
              <dt className="opacity-60">{k}</dt>
              <dd className={k === t.cols.errors && head.errors > 0 ? errText : "font-medium"}>{v}</dd>
            </div>
          ))}
        </dl>
      </section>

      <div className="grid gap-4 lg:grid-cols-2 fit:col-span-12 fit:row-start-4 fit:min-h-0 fit:gap-3">
        <LineChart title={t.chartCalls} times={times} locale={locale} labels={labels} fill zoom={zoom} className={CHART}
          series={[{ name: t.calls, className: "stroke-blue-500", values: chart.map((r) => r.n) }]} />
        <LineChart title={t.chartP95} times={times} locale={locale} labels={labels} fill zoom={zoom} className={CHART}
          // Empty buckets have no latency: NaN leaves a gap instead of a drop to 0.
          series={[{ name: t.cols.p95, className: "stroke-amber-500", values: chart.map((r) => (r.n ? r.p95 : NaN)) }]} />
      </div>

      <div className="flex min-w-0 flex-col gap-4 fit:col-span-6 fit:row-start-5 fit:min-h-0 fit:gap-3">
        <FitPanel className={FIT_FIRST}>
        <section>
          <h2 className="mb-2 text-lg font-semibold">{t.byInstance}</h2>
          <div className={tableBox}>
            <table className="w-full text-sm">
              <thead className="bg-black/5 dark:bg-white/5">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t.cols.instance}</th>
                  <th className={th}>{t.cols.calls}</th>
                  <th className={th}>{t.cols.total}</th>
                  <th className={th}>{t.cols.avg}</th>
                  <th className={th}>{t.cols.p95}</th>
                  <th className={th}>{t.cols.max}</th>
                  <th className={th}>{t.cols.errors}</th>
                </tr>
              </thead>
              <tbody>
                {instances.map((r) => (
                  <tr key={r.instance} className="border-t border-black/10 dark:border-white/10">
                    <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">
                      <Link
                        href={svcHref(r.instance)}
                        className="hover:underline"
                      >
                        {r.instance || "-"}
                      </Link>
                    </td>
                    <td className={td}>{int.format(r.n)}</td>
                    <td className={td}>{ms(r.total)}</td>
                    <td className={td}>{ms(r.avg)}</td>
                    <td className={td}>{ms(r.p95)}</td>
                    <td className={td}>{ms(r.max)}</td>
                    {errCell(r.errors, r.n)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        </FitPanel>

        <FitPanel label={t.callers}>
        <section>
          <h2 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-lg font-semibold">
            {t.callers}
            <span className="text-xs font-normal opacity-60">{t.callersNote}</span>
          </h2>
          <div className={tableBox}>
            <table className="w-full text-sm">
              <thead className="bg-black/5 dark:bg-white/5">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t.cols.caller}</th>
                  <th className={th}>{t.cols.calls}</th>
                  <th className={th}>{t.cols.total}</th>
                  <th className={th}>{t.cols.avg}</th>
                  <th className={th}>{t.cols.errors}</th>
                </tr>
              </thead>
              <tbody>
                {callers.map((r, i) => (
                  <tr key={i} className="border-t border-black/10 dark:border-white/10">
                    <td className="px-3 py-2">
                      {r.name ? (
                        <>
                          <span className="font-mono text-xs wrap-anywhere">{r.name}</span>
                          {r.service !== head.service && <span className="ml-2 text-xs opacity-60">{r.service}</span>}
                        </>
                      ) : (
                        <span className="opacity-60">{t.noParent}</span>
                      )}
                    </td>
                    <td className={td}>{int.format(r.n)}</td>
                    <td className={td}>{ms(r.total)}</td>
                    <td className={td}>{ms(r.avg)}</td>
                    {errCell(r.errors, r.n)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        </FitPanel>
      </div>

      <FitPanel className="fit:col-span-6 fit:row-start-5">
      <section>
        <h2 className="mb-2 text-lg font-semibold">{t.slowest}</h2>
        <div className={tableBox}>
          <table className="w-full text-sm">
            <thead className="bg-black/5 dark:bg-white/5">
              <tr>
                <th className="px-3 py-2 text-left font-medium">{t.cols.time}</th>
                <th className={th}>{t.cols.duration}</th>
                <th className="px-3 py-2 text-left font-medium">{t.cols.instance}</th>
                <th className="px-3 py-2 text-left font-medium">{t.cols.raw}</th>
                <th className={th}>{t.cols.status}</th>
                <th className={th}>{t.cols.trace}</th>
              </tr>
            </thead>
            <tbody>
              {samples.map((r) => (
                <tr key={`${r.traceId}${r.time}${r.ms}`} className="border-t border-black/10 align-top dark:border-white/10">
                  <td className="px-3 py-2 tabular-nums whitespace-nowrap">{when.format(r.time)}</td>
                  <td className={`${td} font-medium`}>{ms(r.ms)}</td>
                  <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">{r.instance}</td>
                  <td className="min-w-72 max-w-2xl px-3 fit:min-w-48 py-2 font-mono text-xs wrap-anywhere">{r.raw}</td>
                  <td className={`${td} ${r.status === "Error" || r.code >= 500 ? errText : ""}`}>
                    {r.code ? `${r.code} · ` : ""}{r.status}
                  </td>
                  <td className={td}>
                    <Link href={`/${locale}/traces/${r.traceId}`} className="text-sky-600 hover:underline dark:text-sky-400">
                      {t.viewTrace}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      </FitPanel>
    </>
  );
}
