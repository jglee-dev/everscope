import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel, { FIT_FIRST } from "@/components/fit-panel";
import { query } from "@/lib/clickhouse";
import { setWindow } from "@/lib/time-window";
import { callSearch, formatMs, parseCallParams, type CallKind } from "@/lib/calls";
import { callRange, detailSql, endpointSearch, headSql, parseEndpointParams, traceRange, type EndpointParams } from "@/lib/endpoints";
import { serviceSource } from "@/lib/rollups";
import { parseTraceParams, traceSearch } from "@/lib/traces";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import LineChart from "../../services/[service]/_charts/line-chart";
import { chip, errText, RangeNav, ScopeLine, tableBox, td, th, type T } from "../ui";
import { nowSeconds } from "@/lib/clock";

export async function generateMetadata(): Promise<Metadata> {
  const { endpoints, common } = await getDictionary();
  return { title: `${endpoints.detailTitle} · ${common.appName}` };
}

export default async function Page({ params, searchParams }: PageProps<"/[lang]/endpoints/[id]">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.endpoints;
  return (
    // PC screens (the `fit` variant, >= 1280x760) get a one-screen grid with no page scroll; panels scroll inside:
    //   title, range | scope | endpoint + KPIs | charts (calls/errors, p95)
    //   by instance over slowest transactions | calls made by this endpoint
    // Smaller screens stack the same sections in DOM order and scroll as a normal page.
    <div
      data-fit-screen
      className="grid grid-cols-1 gap-4 fit:h-full fit:grid-cols-12 fit:grid-rows-[auto_auto_auto_clamp(9rem,22vh,16rem)_minmax(0,1fr)] fit:gap-3"
    >
      <Suspense fallback={<h1 className="text-xl font-semibold fit:col-span-12">{t.detailTitle}</h1>}>
        {Promise.all([params, searchParams]).then(async ([{ id }, sp]) => {
          const p = parseEndpointParams(sp, await nowSeconds());
          const base = `/${locale}/endpoints/${id}`;
          return (
            <>
              {/* An absolute window does not change: nothing to refresh. */}
              {!p.w.absolute && <AutoRefresh seconds={30} />}
              <div className="flex flex-wrap items-center justify-between gap-3 fit:col-span-12 fit:row-start-1">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <h1 className="text-xl font-semibold">{t.detailTitle}</h1>
                  <Link href={`/${locale}/endpoints${endpointSearch(p)}`} className="text-sm text-sky-600 hover:underline dark:text-sky-400">
                    {t.back}
                  </Link>
                </div>
                <RangeNav p={p} base={base} t={t} locale={locale} tt={dict.time} />
              </div>
              <div className="fit:col-span-12 fit:row-start-2">
                <ScopeLine p={p} base={base} t={t} />
              </div>
              <Suspense key={endpointSearch(p)} fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 fit:col-span-12 fit:row-start-3 dark:bg-white/10" />}>
                <Detail id={id} p={p} locale={locale} t={t} zoom={dict.time.zoomHint} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

type Head = { service: string; name: string; n: number; errors: number; avg: number; p95: number; max: number; total: number };
type Bucket = { t: number; n: number; errors: number; p95: number };
type Inst = { instance: string; n: number; errors: number; avg: number; p95: number; max: number; total: number };
type Call = {
  id: string; label: string; method: string; host: string; path: string;
  n: number; total: number; avg: number; p95: number; errors: number; txns: number; perTxn: number;
};
type Sample = { time: number; ms: number; instance: string; status: string; code: number; traceId: string };

async function Detail({ id, p, locale, t, zoom }: { id: string; p: EndpointParams; locale: Locale; t: T; zoom: string }) {
  const src = await serviceSource(p.w);
  const h = headSql(src, p, id);
  const [head] = await query<Head>(h.sql, h.params);
  if (!head) return <p className="py-8 text-center text-sm opacity-60 fit:col-span-12 fit:row-start-3">{t.notFound}</p>;

  const q = detailSql(src, p, head.service, head.name);
  const [chart, instances, sql, http, samples] = await Promise.all([
    query<Bucket>(q.chart.sql, q.chart.params),
    query<Inst>(q.instances.sql, q.instances.params),
    q.raw ? query<Call>(q.sql.sql, q.sql.params) : [],
    q.raw ? query<Call>(q.http.sql, q.http.params) : [],
    q.raw ? query<Sample>(q.slowest.sql, q.slowest.params) : [],
  ]);
  const calls = [...sql.map((r) => ({ ...r, kind: "sql" as CallKind })), ...http.map((r) => ({ ...r, kind: "http" as CallKind }))]
    .sort((a, b) => b.total - a.total);

  const int = new Intl.NumberFormat(locale);
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const ms = (v: number) => formatMs(v, locale);
  const when = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
  const errCell = (e: number, n: number) => (
    <td className={`${td} ${e > 0 ? errText : ""}`}>
      {int.format(e)} <span className="text-xs opacity-80">({pct.format(n ? e / n : 0)})</span>
    </td>
  );
  // An absolute window rides along; those raw-only pages fall back to their range (and say so) if it does not fit.
  const traces = { ...parseTraceParams({}, p.w.now), service: head.service, instances: p.instances, endpoint: head.name, range: traceRange(p.range), w: p.w };
  const callHref = (kind: CallKind, callId: string) =>
    `/${locale}/calls/${callId}${callSearch({ ...parseCallParams({}, p.w.now), kind, range: callRange(p.range), service: head.service, w: p.w })}`;
  // The service page keeps an absolute window (relative ranges differ between the pages, so they are not carried).
  const svcHref = (instance?: string) => {
    const q = setWindow(new URLSearchParams(instance ? { instance } : {}), p.w).toString();
    return `/${locale}/services/${encodeURIComponent(head.service)}${q ? `?${q}` : ""}`;
  };
  const times = chart.map((r) => r.t);
  const labels = { avg: t.avg, max: t.max };
  // Fixed height on small screens; on fit screens the chart stretches to its grid row.
  const CHART = "h-56 rounded-lg border border-black/10 p-4 dark:border-white/10 fit:h-auto fit:min-h-0 fit:px-3 fit:py-2";
  const link = "text-sky-600 hover:underline dark:text-sky-400";

  return (
    <>
      <section className="flex min-w-0 flex-col gap-2 rounded-lg border border-black/10 p-4 dark:border-white/10 fit:col-span-12 fit:row-start-3 fit:gap-1 fit:px-3 fit:py-2">
        <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
          <h2 className="font-mono text-base font-semibold wrap-anywhere">{head.name}</h2>
          <Link href={svcHref()} className="text-sm font-medium hover:underline">
            {head.service}
          </Link>
          <span className="flex gap-3 text-sm">
            <Link href={`/${locale}/traces${traceSearch(traces)}`} className={link}>{t.traces}</Link>
            <Link href={`/${locale}/traces${traceSearch(traces, { status: "error" })}`} className={link}>{t.errorTraces}</Link>
          </span>
        </div>
        <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm tabular-nums">
          {([
            [t.cols.calls, int.format(head.n)],
            [t.cols.total, ms(head.total)],
            [t.avg, ms(head.avg)],
            [t.cols.p95, ms(head.p95)],
            [t.max, ms(head.max)],
            [t.errorRate, `${pct.format(head.errors / head.n)} (${int.format(head.errors)})`],
          ] as const).map(([k, v]) => (
            <div key={k} className="flex gap-1.5">
              <dt className="opacity-60">{k}</dt>
              <dd className={k === t.errorRate && head.errors > 0 ? errText : "font-medium"}>{v}</dd>
            </div>
          ))}
        </dl>
        {src.rollup && <p className="text-xs opacity-60">{t.rollupNote}</p>}
      </section>

      <div className="grid gap-4 lg:grid-cols-2 fit:col-span-12 fit:row-start-4 fit:min-h-0 fit:gap-3">
        <LineChart title={t.chartCalls} times={times} locale={locale} labels={labels} fill zoom={zoom} className={CHART}
          series={[
            { name: t.cols.calls, className: "stroke-blue-500", values: chart.map((r) => r.n) },
            { name: t.cols.errors, className: "stroke-red-500", values: chart.map((r) => r.errors) },
          ]} />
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

        <FitPanel>
        <section>
          <h2 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-lg font-semibold">
            {t.slowest}
            <span className="text-xs font-normal opacity-60">{t.rawNote}</span>
          </h2>
          <div className={tableBox}>
            <table className="w-full text-sm">
              <thead className="bg-black/5 dark:bg-white/5">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t.cols.time}</th>
                  <th className={th}>{t.cols.duration}</th>
                  <th className="px-3 py-2 text-left font-medium">{t.cols.instance}</th>
                  <th className={th}>{t.cols.status}</th>
                  <th className={th}>{t.cols.trace}</th>
                </tr>
              </thead>
              <tbody>
                {samples.map((r) => (
                  <tr key={`${r.traceId}${r.time}${r.ms}`} className="border-t border-black/10 dark:border-white/10">
                    <td className="px-3 py-2 tabular-nums whitespace-nowrap">{when.format(r.time)}</td>
                    <td className={`${td} font-medium`}>{ms(r.ms)}</td>
                    <td className="px-3 py-2 font-mono text-xs whitespace-nowrap">{r.instance}</td>
                    <td className={`${td} ${r.status === "Error" || r.code >= 500 ? errText : ""}`}>
                      {r.code ? `${r.code} · ` : ""}{r.status}
                    </td>
                    <td className={td}>
                      <Link href={`/${locale}/traces/${r.traceId}`} className={link}>{t.viewTrace}</Link>
                    </td>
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
        <h2 className="mb-2 flex flex-wrap items-baseline gap-x-2 text-lg font-semibold">
          {t.downstream}
          {calls.length > 0 && (
            <span className="text-xs font-normal opacity-60">{t.downstreamNote.replace("{n}", int.format(calls[0].txns))}</span>
          )}
          <span className="text-xs font-normal opacity-60">{t.rawNote}</span>
        </h2>
        {calls.length === 0 ? (
          <p className="text-sm opacity-60">{t.noDownstream}</p>
        ) : (
          <div className={tableBox}>
            <table className="w-full text-sm">
              <thead className="bg-black/5 dark:bg-white/5">
                <tr>
                  <th className="px-3 py-2 text-left font-medium">{t.cols.call}</th>
                  <th className={th}>{t.cols.calls}</th>
                  <th className={th}>{t.cols.perTxn}</th>
                  <th className={th}>{t.cols.total}</th>
                  <th className={th}>{t.cols.avg}</th>
                  <th className={th}>{t.cols.p95}</th>
                  <th className={th}>{t.cols.errors}</th>
                </tr>
              </thead>
              <tbody>
                {calls.map((r) => (
                  <tr key={`${r.kind}${r.id}`} className="border-t border-black/10 align-top dark:border-white/10">
                    <td className="min-w-60 max-w-xl px-3 py-2">
                      <span className={`mr-1.5 ${chip}`}>{t.kinds[r.kind]}</span>
                      <Link href={callHref(r.kind, r.id)} title={r.label} className="font-mono text-xs wrap-anywhere text-sky-700 hover:underline dark:text-sky-400">
                        {r.kind === "sql" ? r.label : <><b>{r.method}</b> {r.host}{r.path}</>}
                      </Link>
                    </td>
                    <td className={td}>{int.format(r.n)}</td>
                    <td className={td}>{num.format(r.perTxn)}</td>
                    <td className={`${td} font-medium`}>{ms(r.total)}</td>
                    <td className={td}>{ms(r.avg)}</td>
                    <td className={td}>{ms(r.p95)}</td>
                    {errCell(r.errors, r.n)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      </FitPanel>
    </>
  );
}
