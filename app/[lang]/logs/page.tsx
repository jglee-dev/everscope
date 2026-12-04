import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import { query } from "@/lib/clickhouse";
import { parseFilters, RANGES, ranges, toSearch, type LogFilters } from "@/lib/logs";
import { levels } from "@/lib/severity";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import Histogram from "./histogram";
import LogTable from "./log-table";
import LiveTail from "./live-tail";
import ScopeFields from "./scope-fields";
import { INSTANCE_COL, INSTANCE_STALE_SEC } from "@/lib/scope";
import type { LogStrings } from "./log-row";

export async function generateMetadata(): Promise<Metadata> {
  const { logs, common } = await getDictionary();
  return { title: `${logs.title} · ${common.appName}` };
}

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.logs;
  const loading = <p className="text-sm opacity-60">{dict.common.loading}</p>;
  return (
    // PC screens (the `fit` variant): one screen with no page scroll. Title, filters and a short histogram keep their
    // natural height; the log list takes the rest and scrolls inside (see LogTable / LiveTail).
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <Suspense fallback={<h1 className="text-xl font-semibold fit:text-lg">{t.title}</h1>}>
        {searchParams.then((sp) => {
          const filters = parseFilters(sp);
          const live = sp.live === "1";
          // Keyed by the query so a new search shows the fallback instead of stale rows.
          const key = JSON.stringify(filters);
          return (
            <>
              <div className="flex items-center justify-between gap-3">
                <h1 className="text-xl font-semibold fit:text-lg">{t.title}</h1>
                {/* ?live=1 keeps the live view shareable; it always tails from now, so the page cursor is dropped. */}
                <Link
                  href={`/${locale}/logs?${toSearch(filters, { before: undefined })}${live ? "" : "&live=1"}`}
                  className="rounded border border-black/15 px-3 py-1 text-sm hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10"
                >
                  {live ? t.liveStop : t.live}
                </Link>
              </div>
              <Suspense fallback={loading}>
                <FilterBar key={key} filters={filters} live={live} locale={locale} t={t} />
              </Suspense>
              <Suspense key={`h${key}`} fallback={<div className="h-40 shrink-0 animate-pulse rounded-lg bg-black/5 fit:h-[clamp(6rem,13vh,9rem)] dark:bg-white/10" />}>
                <Histogram filters={filters} locale={locale} t={t} />
              </Suspense>
              {live ? (
                <LiveTail key={key} filters={filters} locale={locale} t={t} />
              ) : (
                <Suspense key={`t${key}`} fallback={loading}>
                  <LogTable filters={filters} locale={locale} t={t} />
                </Suspense>
              )}
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

const field =
  "rounded border border-black/15 bg-background px-2 py-1 text-sm dark:border-white/20";

// Plain GET form: filters live in the URL, so every view is shareable and works without JavaScript.
async function FilterBar({ filters, live, locale, t }: { filters: LogFilters; live: boolean; locale: Locale; t: LogStrings }) {
  const { multiSelect } = (await getDictionary()).common;
  const seconds = RANGES[filters.range].seconds;
  const [services, instances] = await Promise.all([
    query<{ name: string }>(
      `SELECT DISTINCT ServiceName AS name FROM otel_logs
       WHERE Timestamp >= now64(3) - INTERVAL {seconds:UInt32} SECOND ORDER BY name`,
      { seconds },
    ),
    // Instances of the selected service that logged in the range; silent for INSTANCE_STALE_SEC = "no data".
    filters.service
      ? query<{ id: string; stale: number }>(
          `SELECT ${INSTANCE_COL} AS id, max(Timestamp) < now64(3) - INTERVAL {stale:UInt32} SECOND AS stale
           FROM otel_logs
           WHERE Timestamp >= now64(3) - INTERVAL {seconds:UInt32} SECOND AND ServiceName = {service:String} AND id != ''
           GROUP BY id ORDER BY stale, id`,
          { seconds, service: filters.service, stale: INSTANCE_STALE_SEC },
        )
      : ([] as { id: string; stale: number }[]),
  ]);
  const names = services.map((s) => s.name);
  if (filters.service && !names.includes(filters.service)) names.unshift(filters.service);
  const missing = filters.instances.filter((id) => !instances.some((i) => i.id === id));
  instances.unshift(...missing.map((id) => ({ id, stale: 1 })));

  return (
    <form action={`/${locale}/logs`} method="get" aria-label={t.filters} className="flex flex-wrap items-end gap-3 fit:shrink-0 fit:gap-x-3 fit:gap-y-2">
      {live && <input type="hidden" name="live" value="1" />}
      <ScopeFields
        services={names}
        instances={instances}
        service={filters.service}
        selected={filters.instances}
        field={field}
        t={t}
        multi={{ ...multiSelect, all: t.allInstances }}
      />
      <label className="flex flex-col gap-1 text-xs">
        <span className="opacity-70">{t.level}</span>
        <select name="level" defaultValue={filters.level ?? ""} className={field}>
          <option value="">{t.allLevels}</option>
          {levels.map((l) => (
            <option key={l} value={l}>
              {t.atLeast.replace("{level}", t.levels[l])}
            </option>
          ))}
        </select>
      </label>
      <label className="flex min-w-48 flex-1 flex-col gap-1 text-xs">
        <span className="opacity-70">{t.search}</span>
        <input type="search" name="q" defaultValue={filters.q} placeholder={t.searchPlaceholder} maxLength={256} className={field} />
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="opacity-70">{t.traceId}</span>
        <input
          name="traceId"
          defaultValue={filters.traceId}
          pattern="[0-9a-fA-F]{32}"
          maxLength={32}
          spellCheck={false}
          className={`${field} w-72 font-mono`}
        />
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="opacity-70">{t.range}</span>
        <select name="range" defaultValue={filters.range} className={field}>
          {ranges.map((r) => (
            <option key={r} value={r}>
              {t.ranges[r]}
            </option>
          ))}
        </select>
      </label>
      <button
        type="submit"
        className="rounded bg-foreground px-3 py-1 text-sm font-medium text-background hover:opacity-90"
      >
        {t.apply}
      </button>
      <Link href={`/${locale}/logs`} className="py-1 text-sm opacity-70 hover:opacity-100">
        {t.reset}
      </Link>
    </form>
  );
}
