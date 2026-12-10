import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import { query } from "@/lib/clickhouse";
import { callSearch, callSource, formatMs, hostService, KINDS, listSql, parseCallParams, type CallParams, type CallSort } from "@/lib/calls";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import { loadInstances } from "../_dashboard/overview";
import { chip, errText, RangeNav, ScopeLine, StatusClasses, tableBox, td, th, type T } from "./ui";
import { nowSeconds } from "@/lib/clock";

export async function generateMetadata(): Promise<Metadata> {
  const { calls, common } = await getDictionary();
  return { title: `${calls.title} · ${common.appName}` };
}

export default async function Page({ searchParams }: PageProps<"/[lang]/calls">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.calls;
  const base = `/${locale}/calls`;
  return (
    <div className="flex flex-col gap-4">
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then(async (sp) => {
          const p = parseCallParams(sp, await nowSeconds());
          return (
            <>
              {/* An absolute window does not change: nothing to refresh. */}
              {!p.w.absolute && <AutoRefresh seconds={30} />}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                  <h1 className="text-xl font-semibold">{t.title}</h1>
                  <nav aria-label={t.kindsLabel} className="flex gap-1 text-sm">
                    {KINDS.map((k) => (
                      <Link
                        key={k}
                        href={`${base}${callSearch(p, { kind: k, q: "", sort: "total" })}`}
                        aria-current={k === p.kind ? "page" : undefined}
                        className={`border-b-2 px-2 py-1 ${k === p.kind ? "border-sky-500 font-medium" : "border-transparent opacity-70 hover:opacity-100"}`}
                      >
                        {t.kinds[k]}
                      </Link>
                    ))}
                  </nav>
                </div>
                <RangeNav p={p} base={base} t={t} locale={locale} tt={dict.time} />
              </div>
              <ScopeLine p={p} base={base} t={t} />
              <form action={base} method="get" className="flex flex-wrap items-center gap-2 text-sm">
                {/* Plain GET form: everything but q rides along as hidden fields. */}
                {[...new URLSearchParams(callSearch(p, { q: "" }))].map(([k, v], i) => (
                  <input key={i} type="hidden" name={k} value={v} />
                ))}
                <label className="flex min-w-48 flex-1 items-center gap-2 sm:max-w-md">
                  <span className="opacity-70">{t.search}</span>
                  <input
                    type="search"
                    name="q"
                    defaultValue={p.q}
                    placeholder={t.searchPlaceholder[p.kind]}
                    maxLength={200}
                    className="min-w-0 flex-1 rounded border border-black/15 bg-background px-2 py-1 dark:border-white/20"
                  />
                </label>
                <button type="submit" className="rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90">
                  {t.apply}
                </button>
                {p.q && (
                  <Link href={`${base}${callSearch(p, { q: "" })}`} className="opacity-70 hover:opacity-100">
                    {t.reset}
                  </Link>
                )}
              </form>
              <Suspense key={callSearch(p)} fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <CallTable p={p} locale={locale} t={t} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

type Row = {
  id: string; service: string; label: string; sys: string; op: string; tbl: string; method: string; host: string; path: string;
  n: number; total: number; avg: number; p95: number; max: number; errors: number;
  c2: number; c3: number; c4: number; c5: number; allTotal: number; allN: number; allErrors: number;
};

async function CallTable({ p, locale, t }: { p: CallParams; locale: Locale; t: T }) {
  const src = callSource(p);
  const [rows, known] = await Promise.all([
    query<Row>(listSql(src.sql, p.sort), { ...src.params, q: p.q }),
    p.kind === "http" ? loadInstances(p.w.now - p.w.from) /* back to the window start, so a past window's instances are known */ : [],
  ]);
  if (rows.length === 0) return <p className="py-8 text-center text-sm opacity-60">{p.q ? t.noMatch : t.empty[p.kind]}</p>;

  const int = new Intl.NumberFormat(locale);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const ms = (v: number) => formatMs(v, locale);
  const { allN, allTotal, allErrors } = rows[0];
  // q and sort ride along (unused by the detail queries) so "back to the list" returns to this view.
  const detail = (id: string) => `/${locale}/calls/${id}${callSearch(p)}`;
  // shortcut: host hint matches only instance ids / service names seen on Server spans (k8s Service DNS names won't match), use peer.service or the topology edges if that matters.
  const targets = known.map((k) => ({ service: k.service, instance: k.id }));

  // Header cell that sorts by its column (descending); the active one is marked.
  const sortTh = (s: CallSort, label: string) => (
    <th className={th} aria-sort={p.sort === s ? "descending" : undefined}>
      <Link
        href={`/${locale}/calls${callSearch(p, { sort: s })}`}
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
      </p>
      <div className={tableBox}>
        <table className="w-full text-sm">
          <thead className="bg-black/5 dark:bg-white/5">
            <tr>
              <th className="px-3 py-2 text-left font-medium">{p.kind === "sql" ? t.cols.statement : t.cols.request}</th>
              <th className="px-3 py-2 text-left font-medium">{t.cols.service}</th>
              {sortTh("calls", t.cols.calls)}
              {sortTh("total", t.cols.total)}
              <th className={th} title={t.shareOf[p.kind]}>{t.cols.share}</th>
              {sortTh("avg", t.cols.avg)}
              {sortTh("p95", t.cols.p95)}
              <th className={th}>{t.cols.max}</th>
              {sortTh("errors", p.kind === "sql" ? t.cols.errors : t.cols.errorRate)}
              {p.kind === "http" && <th className={th}>{t.cols.status}</th>}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const share = allTotal ? r.total / allTotal : 0;
              const target = p.kind === "http" ? hostService(r.host, targets) : undefined;
              return (
                <tr key={r.id} className="border-t border-black/10 align-top dark:border-white/10">
                  <td className="min-w-72 max-w-xl px-3 py-2">
                    {p.kind === "sql" ? (
                      <>
                        <Link href={detail(r.id)} title={r.label} className="line-clamp-2 font-mono text-xs wrap-anywhere text-sky-700 hover:underline dark:text-sky-400">
                          {r.label}
                        </Link>
                        <span className="mt-1 flex flex-wrap gap-1">
                          {[r.sys, r.op, r.tbl].filter(Boolean).map((c, i) => (
                            <span key={i} className={chip}>{c}</span>
                          ))}
                        </span>
                      </>
                    ) : (
                      <>
                        <Link href={detail(r.id)} title={r.label} className="font-mono text-xs wrap-anywhere text-sky-700 hover:underline dark:text-sky-400">
                          <span className="font-semibold">{r.method}</span> {r.host}
                          <span className="opacity-80">{r.path}</span>
                        </Link>
                        {target && (
                          <Link
                            href={`/${locale}/services/${encodeURIComponent(target)}`}
                            title={t.serviceHintTitle.replace("{service}", target)}
                            className="ml-2 text-xs whitespace-nowrap opacity-70 hover:underline hover:opacity-100"
                          >
                            {t.serviceHint.replace("{service}", target)}
                          </Link>
                        )}
                      </>
                    )}
                  </td>
                  <td className="px-3 py-2 whitespace-nowrap">{r.service}</td>
                  <td className={td}>{int.format(r.n)}</td>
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
                  {p.kind === "http" && (
                    <td className={td}>
                      <StatusClasses r={r} />
                    </td>
                  )}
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
