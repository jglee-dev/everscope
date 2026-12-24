import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel, { FIT_FIRST } from "@/components/fit-panel";
import { query } from "@/lib/clickhouse";
import { ALERT_RANGES, alertSearch, EPISODE_LIMIT, episodesSql, FIRING_LIMIT, firingSql, parseAlertParams, RULES, summarySql, type AlertParams, type AlertRange, type Episode } from "@/lib/alert-history";
import { ensureAlertTables, loadRuleRows, toSettings } from "@/lib/alert-rules";
import { DEFAULT_RULES, formatDuration, ruleState, keyIdOf, type Rule } from "@/lib/alerts";
import { INSTANCE_STALE_SEC } from "@/lib/scope";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import OffNote from "./off-note";

type T = Dictionary["alertsPage"];

export async function generateMetadata(): Promise<Metadata> {
  const { alertsPage, common } = await getDictionary();
  return { title: `${alertsPage.title} · ${common.appName}` };
}

const tab = (on: boolean) => `px-3 py-1 ${on ? "bg-black/10 font-medium dark:bg-white/15" : "opacity-70 hover:opacity-100"}`;
const link = "text-sky-700 hover:underline dark:text-sky-400";

export default async function Page({ searchParams }: PageProps<"/[lang]/alerts">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.alertsPage;
  const base = `/${locale}/alerts`;
  return (
    // PC screens (the `fit` variant, >= 1280x760) get a one-screen layout with no page scroll; panels scroll inside:
    //   title, rule filter / scope, settings and channels links, range
    //   firing now        | episodes table
    //   per-rule summary  |
    // Smaller screens stack the same sections in DOM order and scroll as a normal page.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <AutoRefresh seconds={30} />
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then((sp) => {
          const p = parseAlertParams(sp);
          return (
            <>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <h1 className="text-xl font-semibold">{t.title}</h1>
                <nav aria-label={t.rule} className="flex flex-wrap gap-1 text-sm">
                  {[undefined, ...RULES].map((r) => (
                    <Link
                      key={r ?? "all"}
                      href={`${base}${alertSearch(p, { rule: r })}`}
                      aria-current={r === p.rule ? "page" : undefined}
                      className={`border-b-2 px-2 py-1 ${r === p.rule ? "border-sky-500 font-medium" : "border-transparent opacity-70 hover:opacity-100"}`}
                    >
                      {r ? t.rules[r] : t.allRules}
                    </Link>
                  ))}
                </nav>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <p className="flex flex-wrap items-center gap-1.5 text-xs">
                  <span className="opacity-70">{t.scope}:</span>
                  {p.service ? (
                    <>
                      <span className="rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 font-medium dark:border-sky-700 dark:bg-sky-950/40">{p.service}</span>
                      {p.instances.map((i) => (
                        <span key={i} className="rounded-full border border-black/15 px-2 py-0.5 font-mono dark:border-white/20">
                          {i}
                        </span>
                      ))}
                      <Link href={`${base}${alertSearch(p, { service: undefined, instances: [] })}`} className={link}>
                        {t.clearScope}
                      </Link>
                    </>
                  ) : (
                    <span>{t.allServices}</span>
                  )}
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <Link href={`${base}/settings${alertSearch(p)}`} className={`text-sm ${link}`}>
                    {t.settings}
                  </Link>
                  <Link href={`${base}/channels${alertSearch(p)}`} className={`text-sm ${link}`}>
                    {dict.channels.title}
                  </Link>
                  <nav aria-label={t.range} className="flex rounded-md border border-black/10 text-sm dark:border-white/10">
                    {(Object.keys(ALERT_RANGES) as AlertRange[]).map((r) => (
                      <Link key={r} href={`${base}${alertSearch(p, { range: r })}`} aria-current={r === p.range ? "page" : undefined} className={tab(r === p.range)}>
                        {t.ranges[r]}
                      </Link>
                    ))}
                  </nav>
                </div>
              </div>
              <OffNote locale={locale} t={dict.channels} search={alertSearch(p)} />
              <Suspense key={JSON.stringify(p)} fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <Body p={p} locale={locale} t={t} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

async function Body({ p, locale, t }: { p: AlertParams; locale: Locale; t: T }) {
  await ensureAlertTables();
  const e = episodesSql(p);
  const f = firingSql(p);
  const s = summarySql(p);
  const [episodes, firing, summary, rules] = await Promise.all([
    query<Episode>(e.sql, e.params),
    query<Episode>(f.sql, f.params),
    query<{ rule: Rule; n: number; ms: number }>(s.sql, s.params),
    loadRuleRows().then(toSettings),
  ]);
  if (!episodes.length && !firing.length && !summary.length) {
    return (
      <div className="space-y-2 rounded-lg border border-black/10 p-8 text-center dark:border-white/10">
        <p className="font-medium">{t.noEpisodes}</p>
        <p className="text-sm opacity-60">{t.emptyNote}</p>
        <p className="text-sm opacity-60">{t.retention}</p>
      </div>
    );
  }

  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium", hourCycle: "h23" });
  const dur = (ms: number) => formatDuration(ms / 1000, t.dur);
  // Same rule as the Teams card's CLOSED: an instance that stopped without reporting again (summary `ago=<s>s` at resolve).
  const closed = (a: Episode) => {
    const ago = /ago=(\d+)s/.exec(a.last)?.[1];
    return a.rule === "instance_down" && a.stop > 0 && (ago === undefined || Number(ago) > INSTANCE_STALE_SEC);
  };
  const svcHref = (a: Episode) => !a.service ? `/${locale}/settings/status` : `/${locale}/services/${encodeURIComponent(a.service)}${a.instance ? `?${new URLSearchParams({ instance: a.instance })}` : ""}`;
  const shown = episodes.slice(0, EPISODE_LIMIT);

  return (
    <div className="grid grid-cols-1 gap-4 fit:min-h-0 fit:flex-1 fit:grid-cols-12 fit:gap-3">
      <div className="flex min-w-0 flex-col gap-4 fit:col-span-4 fit:min-h-0 fit:gap-3">
        <FitPanel className={FIT_FIRST}>
          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">
              {t.firingNow} <span className="text-sm font-normal opacity-60">{firing.length > FIRING_LIMIT ? `${FIRING_LIMIT}+` : firing.length}</span>
            </h2>
            {firing.length === 0 ? (
              <p className="text-sm opacity-60">{t.noneFiring}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {firing.slice(0, FIRING_LIMIT).map((a) => {
                  const state = ruleState(rules.get(a.service) ?? DEFAULT_RULES, a.rule, a.now / 1000);
                  return (
                    <li key={a.key} className="rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm dark:border-red-800 dark:bg-red-950/30">
                      <div className="flex flex-wrap items-center gap-x-2">
                        <span className="font-semibold text-red-700 dark:text-red-400">{t.rules[a.rule]}</span>
                        <span className="wrap-anywhere">
                          {a.service || t.systemWide}
                          {a.instance && <span className="font-mono text-xs"> / {a.instance}</span>}
                        </span>
                        {state !== "active" && <span className="rounded bg-black/10 px-1.5 text-xs dark:bg-white/15">{state === "muted" ? t.muted : t.disabled}</span>}
                      </div>
                      <p className="text-xs opacity-70">
                        <span title={abs.format(a.start)}>{t.since.replace("{t}", abs.format(a.start))}</span> · {dur(a.now - a.start)}
                      </p>
                      <p className="font-mono text-xs wrap-anywhere">
                        <span className="opacity-60">{t.last}:</span> {a.last}
                      </p>
                      <p className="flex gap-3 text-xs">
                        <Link href={svcHref(a)} className={link}>
                          {a.service ? t.serviceLink : t.statusLink}
                        </Link>
                        {a.rule === "slo_burn" && (
                          <Link href={`/${locale}/slo/${encodeURIComponent(keyIdOf(a.key))}`} className={link}>
                            {t.sloLink}
                          </Link>
                        )}
                        {a.rule === "error_regressed" && (
                          <Link href={`/${locale}/errors/${encodeURIComponent(keyIdOf(a.key))}`} className={link}>
                            {t.errorLink}
                          </Link>
                        )}
                        {a.rule === "service_critical" && (
                          <Link href={`/${locale}/traces?${new URLSearchParams({ service: a.service, status: "error" })}`} className={link}>
                            {t.errorTraces}
                          </Link>
                        )}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </FitPanel>
        <FitPanel label={t.summaryTitle.replace("{range}", t.ranges[p.range])}>
          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">{t.summaryTitle.replace("{range}", t.ranges[p.range])}</h2>
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              {RULES.map((r) => {
                const row = summary.find((x) => x.rule === r);
                return (
                  <div key={r} className="contents">
                    <dt className="opacity-70">{t.rules[r]}</dt>
                    <dd className="tabular-nums">{t.summary.replace("{n}", String(row?.n ?? 0)).replace("{d}", dur(row?.ms ?? 0))}</dd>
                  </div>
                );
              })}
            </dl>
            <p className="text-xs opacity-60">{t.retention}</p>
          </section>
        </FitPanel>
      </div>

      <FitPanel className="fit:col-span-8">
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">{t.history}</h2>
          {shown.length === 0 ? (
            <p className="py-6 text-center text-sm opacity-60">{t.noEpisodes}</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10 fit:overflow-visible fit:rounded-none fit:border-0">
              <table className="w-full text-sm">
                <thead className="bg-background fit:sticky fit:top-0 fit:z-10">
                  <tr className="bg-black/5 text-left dark:bg-white/5">
                    {[t.cols.start, t.cols.end, t.cols.duration, t.cols.rule, t.cols.service, t.cols.instance, t.cols.summary].map((c) => (
                      <th key={c} className="px-3 py-2 font-medium whitespace-nowrap">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {shown.map((a) => (
                    <tr key={`${a.key}|${a.start}`} className="border-t border-black/10 align-top dark:border-white/10">
                      <td className="px-3 py-2 whitespace-nowrap tabular-nums">{abs.format(a.start)}</td>
                      <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                        {a.stop ? abs.format(a.stop) : <span className="font-semibold text-red-600 dark:text-red-400">{t.ongoing}</span>}
                        {closed(a) && <span className="ml-1.5 rounded bg-amber-100 px-1.5 text-xs text-amber-900 dark:bg-amber-950/60 dark:text-amber-200">{t.closed}</span>}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap tabular-nums">{dur((a.stop || a.now) - a.start)}</td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        {a.rule === "error_regressed" ? (
                          <Link href={`/${locale}/errors/${encodeURIComponent(keyIdOf(a.key))}`} className="hover:underline">
                            {t.rules[a.rule]}
                          </Link>
                        ) : (
                          t.rules[a.rule]
                        )}
                      </td>
                      <td className="px-3 py-2 whitespace-nowrap">
                        <Link href={svcHref(a)} className="hover:underline">
                          {a.service || t.systemWide}
                        </Link>
                      </td>
                      <td className="px-3 py-2 font-mono text-xs wrap-anywhere">{a.instance}</td>
                      <td className="px-3 py-2 font-mono text-xs wrap-anywhere">{a.fired}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {episodes.length > EPISODE_LIMIT && <p className="text-xs opacity-60">{t.capped.replace("{n}", String(EPISODE_LIMIT))}</p>}
        </section>
      </FitPanel>
    </div>
  );
}
