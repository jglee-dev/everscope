import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import { query } from "@/lib/clickhouse";
import { scopeWhere } from "@/lib/scope";
import { RAW_TTL_SECONDS } from "@/lib/rollups";
import {
  bucketSql, errorStep, GROUP_LIMIT, denseBuckets, errorSearch, occurrencesSql, parseErrorParams, relativeTime, stateSql, STATUS_FILTER_SQL,
  type ErrorParams, type ErrorState,
} from "@/lib/errors";
import { ensureErrorStatusTable, statusCte } from "@/lib/error-status";
import { setWindow, windowParams, windowStart, windowWhere } from "@/lib/time-window";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import { NewBadge, RangeNav, ScopeChips, ServiceDot, Sparkline, StatusBadge, StatusNav } from "./parts";
import { nowSeconds } from "@/lib/clock";

export async function generateMetadata(): Promise<Metadata> {
  const { errors, common } = await getDictionary();
  return { title: `${errors.title} · ${common.appName}` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.errors;
  const base = `/${locale}/errors`;
  return (
    // PC screens (the `fit` variant): the group table scrolls inside its panel, not the page.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then(async (sp) => {
          const p = parseErrorParams(sp, await nowSeconds());
          return (
            <>
              {/* An absolute window does not change: nothing to refresh. */}
              {!p.w.absolute && <AutoRefresh seconds={30} />}
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex min-w-0 flex-col gap-1">
                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
                    <h1 className="text-xl font-semibold">{t.title}</h1>
                    <StatusNav base={base} p={p} t={t} />
                  </div>
                  <ScopeChips base={base} p={p} t={t} />
                </div>
                <RangeNav base={base} p={p} t={t} locale={locale} tt={dict.time} />
              </div>
              {/* Plain GET form: the view lives in the URL. */}
              <form action={base} method="get" role="search" className="flex flex-wrap items-end gap-2">
                {p.range !== "1h" && <input type="hidden" name="range" value={p.range} />}
                {p.service && <input type="hidden" name="service" value={p.service} />}
                {p.instances.map((i) => <input key={i} type="hidden" name="instance" value={i} />)}
                {p.sort !== "count" && <input type="hidden" name="sort" value={p.sort} />}
                {p.status !== "active" && <input type="hidden" name="status" value={p.status} />}
                {[...setWindow(new URLSearchParams(), p.w)].map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
                <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs sm:max-w-md">
                  <span className="opacity-70">{t.search}</span>
                  <input
                    type="search"
                    name="q"
                    defaultValue={p.q}
                    placeholder={t.searchPlaceholder}
                    maxLength={200}
                    className="rounded border border-black/15 bg-background px-2 py-1 text-sm dark:border-white/20"
                  />
                </label>
                <button type="submit" className="rounded bg-foreground px-3 py-1 text-sm font-medium text-background hover:opacity-90">
                  {t.apply}
                </button>
                {p.q && (
                  <Link href={`${base}${errorSearch(p, { q: undefined })}`} className="py-1 text-sm opacity-70 hover:opacity-100">
                    {t.clear}
                  </Link>
                )}
              </form>
              <Suspense key={errorSearch(p)} fallback={<div className="h-60 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <Groups p={p} locale={locale} t={t} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

type Group = {
  fp: string; service: string; type: string; message: string; location: string; src: string;
  n: number; traces: number; instances: number; first: number; last: number; now: number; total: number; groups: number;
  spark: [number[], number[]]; state: ErrorState; assignee: string;
};

async function Groups({ p, locale, t }: { p: ErrorParams; locale: Locale; t: Dictionary["errors"] }) {
  const step = errorStep(p);
  const scope = scopeWhere(p);
  const params = { ...scope.params, step, ...(p.q && { q: p.q }) };
  // occ.-qualified: bare `type`/`message` would resolve to the argMax(...) aliases below (ILLEGAL_AGGREGATION).
  const qSql = p.q ? " AND (positionCaseInsensitiveUTF8(occ.type, {q:String}) > 0 OR positionCaseInsensitiveUTF8(occ.message, {q:String}) > 0)" : "";
  await ensureErrorStatusTable();
  // Each exception event counts once; the same exception recorded on several spans of a trace shows as n > traces.
  // Triage status joined in (the status table holds only triaged groups), filtered before the limit; totals count the filtered groups.
  // shortcut: regressed = seen after resolved_at within this window, so an absolute window in the past misses later regressions.
  const rows = await query<Group>(
    `WITH ${occurrencesSql(scope.sql, windowWhere(p.w, "Timestamp"))}, ${statusCte()}
     SELECT *, sum(n) OVER () AS total, count() OVER () AS groups FROM (
       SELECT g.*, toUnixTimestamp(g.lastTs) AS last, st.assignee AS assignee, ${stateSql("st.status", "st.resolved_at", "g.lastTs")} AS state
       FROM (
         SELECT fp, any(service) AS service, argMax(type, ts) AS type, argMax(message, ts) AS message, any(location) AS location,
           any(src) AS src, count() AS n, uniqExact(TraceId) AS traces, uniqExact(instance) AS instances,
           toUnixTimestamp(min(ts)) AS first, max(ts) AS lastTs, toUnixTimestamp(now()) AS now,
           sumMap([toUInt8(${bucketSql(p.w)})], [toUInt32(1)]) AS spark
         FROM occ WHERE 1${qSql} GROUP BY fp
       ) AS g LEFT JOIN st ON st.id = g.fp
     )
     WHERE ${STATUS_FILTER_SQL[p.status]}
     ORDER BY state = 'regressed' DESC, ${p.sort === "recent" ? "last" : "n"} DESC, fp LIMIT {limit:UInt32}`,
    { ...params, ...windowParams(p.w), limit: GROUP_LIMIT + 1 },
  );
  if (rows.length === 0) {
    return (
      <p className="rounded-lg border border-black/10 py-10 text-center text-sm opacity-70 dark:border-white/10">
        {p.q ? t.emptyFiltered : p.status === "all" ? t.empty : t.emptyStatus}
      </p>
    );
  }
  const capped = rows.length > GROUP_LIMIT;
  const groups = rows.slice(0, GROUP_LIMIT);
  // "New" = nothing earlier in the whole raw retention; the scan is limited to the groups shown.
  const firstAll = await query<{ fp: string; first: number }>(
    `WITH ${occurrencesSql(scope.sql)}
     SELECT fp, toUnixTimestamp(min(ts)) AS first FROM occ WHERE fp IN {fps:Array(String)} GROUP BY fp`,
    { ...scope.params, since: RAW_TTL_SECONDS, fps: groups.map((g) => g.fp) },
  );
  const firstBy = new Map(firstAll.map((r) => [r.fp, r.first]));
  const now = rows[0].now;
  // "new" = first seen inside the window.
  const start = windowStart(p.w, now);
  const int = new Intl.NumberFormat(locale);
  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium", hourCycle: "h23" });
  // q and sort ride along so the detail page's back link returns to this exact list.
  const detail = (fp: string) => `/${locale}/errors/${fp}${errorSearch(p)}`;
  const th = "px-3 py-2 font-medium text-right whitespace-nowrap";
  const td = "px-3 py-2 text-right tabular-nums whitespace-nowrap";
  const sortLink = (key: ErrorParams["sort"], label: string) => (
    <Link
      href={`/${locale}/errors${errorSearch(p, { sort: key })}`}
      title={t.sortBy.replace("{col}", label)}
      className={p.sort === key ? "underline underline-offset-4" : "hover:underline"}
    >
      {label}
      {p.sort === key && " ↓"}
    </Link>
  );

  return (
    <section className="flex flex-col gap-2 fit:min-h-0 fit:flex-1">
      <p className="text-sm opacity-70">
        {t.totals.replace("{n}", int.format(rows[0].total)).replace("{g}", int.format(rows[0].groups))}
        {capped && ` · ${t.capped.replace("{n}", String(GROUP_LIMIT))}`}
      </p>
      <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10 fit:min-h-0 fit:overflow-auto">
        <table className="w-full text-sm">
          <thead className="bg-black/5 dark:bg-white/5">
            <tr>
              <th className="px-3 py-2 text-left font-medium">{t.error}</th>
              <th className="px-3 py-2 text-left font-medium whitespace-nowrap">
                {t.statusCol} · {t.assignee}
              </th>
              <th className="px-3 py-2 text-left font-medium">{t.service}</th>
              <th className={th} aria-sort={p.sort === "count" ? "descending" : undefined}>{sortLink("count", t.occurrences)}</th>
              <th className={th}>{t.traces}</th>
              <th className={th}>{t.instances}</th>
              <th className={th}>{t.firstSeen}</th>
              <th className={th} aria-sort={p.sort === "recent" ? "descending" : undefined}>{sortLink("recent", t.lastSeen)}</th>
              <th className="px-3 py-2 text-left font-medium">{t.trend}</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => {
              const isNew = (firstBy.get(g.fp) ?? g.first) >= start;
              return (
                <tr
                  key={g.fp}
                  className={`border-t border-black/10 align-top dark:border-white/10 ${g.state === "regressed" ? "bg-red-50 hover:bg-red-100/70 dark:bg-red-950/30 dark:hover:bg-red-950/50" : "hover:bg-black/[.03] dark:hover:bg-white/[.04]"}`}
                >
                  <td className="max-w-[36rem] px-3 py-2">
                    <div className="flex min-w-0 items-center gap-2">
                      <Link href={detail(g.fp)} className="truncate font-semibold text-sky-700 hover:underline dark:text-sky-400" title={g.type}>
                        {g.type}
                      </Link>
                      {isNew && <NewBadge t={t} />}
                    </div>
                    {g.message && g.message !== g.type && (
                      <div className="truncate" title={g.message}>{g.message}</div>
                    )}
                    <div className="truncate font-mono text-xs opacity-60" title={g.location || t.noStack}>
                      {g.location || t.noStack}
                    </div>
                  </td>
                  <td className="px-3 py-2">
                    <StatusBadge state={g.state} t={t} />
                    <div className={`mt-1 text-xs whitespace-nowrap ${g.assignee ? "" : "opacity-50"}`}>{g.assignee || t.unassigned}</div>
                  </td>
                  <td className="px-3 py-2">
                    <span className="flex items-center gap-1.5 whitespace-nowrap">
                      <ServiceDot name={g.service} />
                      {g.service}
                    </span>
                  </td>
                  <td className={`${td} font-semibold`}>{int.format(g.n)}</td>
                  <td className={td}>{int.format(g.traces)}</td>
                  <td className={td}>{int.format(g.instances)}</td>
                  <td className={td} title={abs.format(g.first * 1000)}>{relativeTime(now - g.first, locale)}</td>
                  <td className={td} title={abs.format(g.last * 1000)}>{relativeTime(now - g.last, locale)}</td>
                  <td className="px-3 py-2">
                    <Sparkline counts={denseBuckets(g.spark[0], g.spark[1])} />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </section>
  );
}
