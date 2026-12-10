import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import { query } from "@/lib/clickhouse";
import { formatMs } from "@/lib/calls";
import { endpointSearch, listSql, parseEndpointParams, type EndpointParams, type EndpointSort } from "@/lib/endpoints";
import { serviceSource } from "@/lib/rollups";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import { errText, RangeNav, ScopeLine, tableBox, td, th, type T } from "./ui";
import { nowSeconds } from "@/lib/clock";

export async function generateMetadata(): Promise<Metadata> {
  const { endpoints, common } = await getDictionary();
  return { title: `${endpoints.title} · ${common.appName}` };
}

export default async function Page({ searchParams }: PageProps<"/[lang]/endpoints">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.endpoints;
  const base = `/${locale}/endpoints`;
  return (
    <div className="flex flex-col gap-4">
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then(async (sp) => {
          const p = parseEndpointParams(sp, await nowSeconds());
          return (
            <>
              {/* An absolute window does not change: nothing to refresh. */}
              {!p.w.absolute && <AutoRefresh seconds={30} />}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <h1 className="text-xl font-semibold">{t.title}</h1>
                <RangeNav p={p} base={base} t={t} locale={locale} tt={dict.time} />
              </div>
              <ScopeLine p={p} base={base} t={t} />
              <form action={base} method="get" className="flex flex-wrap items-center gap-2 text-sm">
                {/* Plain GET form: everything but q rides along as hidden fields. */}
                {[...new URLSearchParams(endpointSearch(p, { q: "" }))].map(([k, v], i) => (
                  <input key={i} type="hidden" name={k} value={v} />
                ))}
                <label className="flex min-w-48 flex-1 items-center gap-2 sm:max-w-md">
                  <span className="opacity-70">{t.search}</span>
                  <input
                    type="search"
                    name="q"
                    defaultValue={p.q}
                    placeholder={t.searchPlaceholder}
                    maxLength={200}
                    className="min-w-0 flex-1 rounded border border-black/15 bg-background px-2 py-1 dark:border-white/20"
                  />
                </label>
                <button type="submit" className="rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90">
                  {t.apply}
                </button>
                {p.q && (
                  <Link href={`${base}${endpointSearch(p, { q: "" })}`} className="opacity-70 hover:opacity-100">
                    {t.reset}
                  </Link>
                )}
              </form>
              <Suspense key={endpointSearch(p)} fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <EndpointTable p={p} locale={locale} t={t} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

type Row = {
  id: string; service: string; name: string; n: number; errors: number; avg: number; p95: number; max: number; total: number;
  allTotal: number; allN: number; allErrors: number;
};

async function EndpointTable({ p, locale, t }: { p: EndpointParams; locale: Locale; t: T }) {
  const src = await serviceSource(p.w);
  const list = listSql(src, p);
  const rows = await query<Row>(list.sql, list.params);
  if (rows.length === 0) return <p className="py-8 text-center text-sm opacity-60">{p.q ? t.noMatch : t.empty}</p>;

  const int = new Intl.NumberFormat(locale);
  const rate = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const ms = (v: number) => formatMs(v, locale);
  const { allN, allTotal, allErrors } = rows[0];
  // q and sort ride along (unused by the detail queries) so "back to the list" returns to this view.
  const detail = (id: string) => `/${locale}/endpoints/${id}${endpointSearch(p)}`;

  // Header cell that sorts by its column (descending); the active one is marked.
  const sortTh = (s: EndpointSort, label: string) => (
    <th className={th} aria-sort={p.sort === s ? "descending" : undefined}>
      <Link
        href={`/${locale}/endpoints${endpointSearch(p, { sort: s })}`}
        title={t.sortBy.replace("{col}", label)}
        className={p.sort === s ? "underline underline-offset-4" : "hover:underline"}
      >
        {label}
        {p.sort === s && " ↓"}
      </Link>
    </th>
  );

  return (
    <section className="flex flex-col gap-2">
      <p className="text-sm">
        {t.summary
          .replace("{calls}", int.format(allN))
          .replace("{time}", ms(allTotal))
          .replace("{errors}", int.format(allErrors))}
        {src.rollup && <span className="ml-2 text-xs opacity-60">{t.rollupNote}</span>}
      </p>
      <div className={tableBox}>
        <table className="w-full text-sm">
          <thead className="bg-black/5 dark:bg-white/5">
            <tr>
              <th className="px-3 py-2 text-left font-medium">{t.cols.endpoint}</th>
              <th className="px-3 py-2 text-left font-medium">{t.cols.service}</th>
              {sortTh("calls", t.cols.calls)}
              <th className={th}>{t.cols.perMin}</th>
              {sortTh("total", t.cols.total)}
              <th className={th} title={t.shareOf}>{t.cols.share}</th>
              <th className={th}>{t.cols.avg}</th>
              {sortTh("p95", t.cols.p95)}
              <th className={th}>{t.cols.max}</th>
              {sortTh("errors", t.cols.errors)}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const share = allTotal ? r.total / allTotal : 0;
              return (
                <tr key={r.id} className="border-t border-black/10 align-top dark:border-white/10">
                  <td className="min-w-60 max-w-xl px-3 py-2">
                    <Link href={detail(r.id)} title={r.name} className="font-mono text-xs wrap-anywhere text-sky-700 hover:underline dark:text-sky-400">
                      {r.name}
                    </Link>
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">
                    <Link href={`/${locale}/services/${encodeURIComponent(r.service)}`} className="hover:underline">
                      {r.service}
                    </Link>
                  </td>
                  <td className={td}>{int.format(r.n)}</td>
                  <td className={td}>{rate.format(r.n / (p.w.seconds / 60))}</td>
                  <td className={`${td} font-medium`}>{ms(r.total)}</td>
                  <td className={td}>
                    <span className="inline-flex items-center gap-2">
                      <span className="h-1.5 w-16 overflow-hidden rounded bg-black/10 dark:bg-white/10" aria-hidden="true">
                        <span className="block h-full bg-sky-500" style={{ width: `${share * 100}%` }} />
                      </span>
                      {pct.format(share)}
                    </span>
                  </td>
                  <td className={td}>{ms(r.avg)}</td>
                  <td className={td}>{ms(r.p95)}</td>
                  <td className={td}>{ms(r.max)}</td>
                  <td className={`${td} ${r.errors > 0 ? errText : ""}`}>
                    {int.format(r.errors)} <span className="text-xs opacity-80">({pct.format(r.errors / r.n)})</span>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.length === 100 && <p className="text-xs opacity-60">{t.more}</p>}
    </section>
  );
}
