import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel, { FIT_FIRST } from "@/components/fit-panel";
import { query } from "@/lib/clickhouse";
import { parseScope, scopeWhere, type Scope } from "@/lib/scope";
import { ACTIVE_BODY, ACTIVE_LIMIT, ACTIVE_LOOKBACK_SEC, activeSql, BUCKETS, byInstance, levelOf, requests, type ActiveRow, type Level } from "@/lib/active";
import { formatMs } from "@/lib/calls";
import { relativeTime } from "@/lib/errors";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";

type T = Dictionary["active"];

export async function generateMetadata(): Promise<Metadata> {
  const { active, common } = await getDictionary();
  return { title: `${active.title} · ${common.appName}` };
}

// Literal class strings so Tailwind picks them up.
const BAR: Record<Level, string> = { normal: "bg-sky-500", warning: "bg-amber-500", critical: "bg-red-500" };
const TEXT: Record<Level, string> = {
  normal: "",
  warning: "font-semibold text-amber-700 dark:text-amber-400",
  critical: "font-semibold text-red-600 dark:text-red-400",
};
// Request list columns (header and each row share them): elapsed, endpoint, service / instance, thread, state.
const COLS = "grid grid-cols-[5.5rem_minmax(0,2fr)_minmax(0,1.5fr)_minmax(0,1.2fr)_7.5rem] gap-3 px-3 py-1.5";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.active;
  return (
    // PC screens (the `fit` variant): one screen with no page scroll. Title, then the bucket columns and the
    // per-instance table side by side, then the request list taking the rest and scrolling inside.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <AutoRefresh seconds={5} />
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h1 className="text-xl font-semibold fit:text-lg">{t.title}</h1>
        <p className="text-sm opacity-60">{t.note}</p>
      </div>
      <Suspense fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
        {searchParams.then((sp) => {
          const scope = parseScope(sp);
          return <Active key={JSON.stringify(scope)} scope={scope} locale={locale} t={t} />;
        })}
      </Suspense>
    </div>
  );
}

async function Active({ scope, locale, t }: { scope: Scope; locale: Locale; t: T }) {
  const w = scopeWhere(scope);
  const rows = await query<ActiveRow>(activeSql(w.sql), { ...w.params, lookback: ACTIVE_LOOKBACK_SEC, body: ACTIVE_BODY, limit: ACTIVE_LIMIT });
  if (rows.length === 0)
    return (
      <div className="space-y-2 rounded-lg border border-black/10 p-8 text-center dark:border-white/10">
        <p className="font-medium">{t.empty}</p>
        <p className="mx-auto max-w-2xl text-sm opacity-60">{t.emptyHint}</p>
      </div>
    );

  const instances = byInstance(rows);
  const list = requests(rows);
  const totals = BUCKETS.map((_, i) => instances.reduce((n, s) => n + s.buckets[i], 0));
  const peak = Math.max(1, ...totals);
  const int = new Intl.NumberFormat(locale);
  const total = instances.reduce((n, s) => n + s.total, 0);
  const reported = totals.reduce((a, b) => a + b, 0);

  return (
    <>
      <div className={`grid gap-4 fit:min-h-0 fit:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] fit:grid-rows-[minmax(0,1fr)] fit:gap-3 ${FIT_FIRST}`}>
        <FitPanel label={t.buckets}>
          <section className="flex h-full flex-col gap-2">
            <h2 className="font-semibold">
              {t.buckets} <span className="font-normal opacity-60">· {int.format(reported)}</span>
            </h2>
            <ol className="grid h-36 grid-cols-4 items-end gap-3 fit:h-auto fit:min-h-28 fit:flex-1">
              {BUCKETS.map((b, i) => (
                <li key={b.key} className="flex h-full flex-col items-center justify-end gap-1 text-xs">
                  <span className={`tabular-nums ${TEXT[b.level]}`}>{int.format(totals[i])}</span>
                  <span className={`w-full rounded-t ${BAR[b.level]}`} style={{ height: `${(totals[i] / peak) * 100}%`, minHeight: totals[i] ? 2 : 0 }} />
                  <span className="opacity-70">{t.bucketLabels[b.key]}</span>
                </li>
              ))}
            </ol>
          </section>
        </FitPanel>
        <FitPanel label={t.instances}>
          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">{t.instances}</h2>
            <table className="w-full text-sm">
              <thead className="bg-background text-left text-xs fit:sticky fit:top-0 fit:z-10">
                <tr className="opacity-70">
                  <th className="px-2 py-1 font-medium">{t.cols.service}</th>
                  <th className="px-2 py-1 font-medium">{t.cols.instance}</th>
                  <th className="px-2 py-1 text-right font-medium">{t.cols.active}</th>
                  <th className="w-1/3 px-2 py-1 font-medium">{t.cols.elapsed}</th>
                  <th className="px-2 py-1 text-right font-medium">{t.cols.snapshot}</th>
                </tr>
              </thead>
              <tbody>
                {instances.map((s) => {
                  const reported = s.buckets.reduce((a, b) => a + b, 0);
                  return (
                    <tr key={`${s.service}/${s.instance}`} className="border-t border-black/10 dark:border-white/10">
                      <td className="px-2 py-1">{s.service}</td>
                      <td className="px-2 py-1 font-mono text-xs">{s.instance}</td>
                      <td
                        className="px-2 py-1 text-right font-medium tabular-nums"
                        title={s.total > reported ? t.notShown.replace("{n}", int.format(s.total - reported)) : undefined}
                      >
                        {int.format(s.total)}
                      </td>
                      <td className="px-2 py-1">
                        <span className="flex h-2 overflow-hidden rounded bg-black/10 dark:bg-white/10" aria-hidden="true">
                          {s.buckets.map((n, i) => (
                            <span key={i} className={BAR[BUCKETS[i].level]} style={{ width: `${(n / Math.max(1, reported)) * 100}%` }} />
                          ))}
                        </span>
                        <span className="sr-only">{BUCKETS.map((b, i) => `${t.bucketLabels[b.key]} ${s.buckets[i]}`).join(", ")}</span>
                      </td>
                      <td className="px-2 py-1 text-right text-xs whitespace-nowrap opacity-70">{relativeTime(s.ageSec, locale)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </section>
        </FitPanel>
      </div>
      <FitPanel className="fit:flex-1">
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">
            {t.requests} <span className="font-normal opacity-60">· {int.format(list.length)}</span>
          </h2>
          {list.length === 0 ? (
            <p className="py-6 text-center text-sm opacity-60">{total === 0 ? t.idle : t.notShown.replace("{n}", int.format(total))}</p>
          ) : (
            // Fit: the panel scrolls both ways, so the header can stick to its top.
            <div className="overflow-x-auto rounded-lg border border-black/10 text-sm fit:w-max fit:min-w-full fit:overflow-visible fit:border-0 dark:border-white/10">
              <div className="min-w-[52rem]">
                <div className="bg-background fit:sticky fit:top-0 fit:z-10">
                  <div className={`${COLS} bg-black/5 text-xs font-medium dark:bg-white/5`}>
                    <span className="text-right">{t.cols.elapsed}</span>
                    <span>{t.cols.endpoint}</span>
                    <span>
                      {t.cols.service} / {t.cols.instance}
                    </span>
                    <span>{t.cols.thread}</span>
                    <span>{t.cols.state}</span>
                  </div>
                </div>
                {list.map((r) => (
                  <Request key={`${r.instance}/${r.span}`} r={r} locale={locale} t={t} />
                ))}
              </div>
            </div>
          )}
        </section>
      </FitPanel>
    </>
  );
}

/** One request; the row expands to the stack trace (captured only after 1 s) and the links. */
function Request({ r, locale, t }: { r: ActiveRow; locale: Locale; t: T }) {
  const link = "text-sky-700 hover:underline dark:text-sky-400";
  return (
    <details className="border-t border-black/10 dark:border-white/10">
      {/* Text only: links inside <summary> (a button) are unreachable for screen readers; they live in the panel. */}
      <summary className={`${COLS} cursor-pointer list-none items-baseline hover:bg-black/5 dark:hover:bg-white/5 [&::-webkit-details-marker]:hidden`}>
        <span className={`text-right tabular-nums ${TEXT[levelOf(r.elapsed)]}`}>{formatMs(r.elapsed, locale)}</span>
        <span className="truncate font-mono text-xs">{r.name}</span>
        <span className="truncate">
          {r.service} <span className="font-mono text-xs opacity-70">{r.instance}</span>
        </span>
        <span className="truncate font-mono text-xs">{r.thread}</span>
        <span className="font-mono text-xs">{r.state}</span>
      </summary>
      <div className="space-y-1 px-3 pb-2 pl-[7rem]">
        <p className="flex gap-4 text-xs">
          <Link href={`/${locale}/traces/${r.trace}`} className={link}>
            {t.traceHint}
          </Link>
          {r.endpoint && (
            <Link href={`/${locale}/endpoints/${r.endpoint}`} className={link}>
              {t.endpointHint}
            </Link>
          )}
        </p>
        {r.stack ? (
          <>
            <p className="text-xs opacity-60">{t.stack}</p>
            <pre className="overflow-x-auto font-mono text-xs leading-5">{r.stack}</pre>
          </>
        ) : (
          <p className="text-xs opacity-60">{t.noStack}</p>
        )}
      </div>
    </details>
  );
}
