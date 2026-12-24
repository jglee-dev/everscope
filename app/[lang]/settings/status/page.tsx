import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import FitPanel, { FIT_FIRST } from "@/components/fit-panel";
import { formatDuration } from "@/lib/alerts";
import { nowSeconds } from "@/lib/clock";
import { DISK_LOW, diskBelow, formatBytes, freePct, growthPerDay, ingestState, lastRun, loadStatus, rollupState, schedulerState, type Freshness, type SchedulerRun, type Signal } from "@/lib/health";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";

type T = Dictionary["status"];
type Dur = Dictionary["alertsPage"]["dur"];
type Check = { label: string; text: string; bad?: boolean; note?: string };

export async function generateMetadata(): Promise<Metadata> {
  const { status, common } = await getDictionary();
  return { title: `${status.title} · ${common.appName}` };
}

const SIGNALS: Signal[] = ["traces", "logs", "metrics"];
const th = "px-3 py-2 text-left font-medium whitespace-nowrap";
const td = "px-3 py-2";
const num = `${td} text-right tabular-nums whitespace-nowrap`;
const bad = "font-medium text-red-600 dark:text-red-400";

export default async function Page() {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.status;
  return (
    // PC screens (the `fit` variant): title on top; checks and signals on the left, the table sizes scroll on the right.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <AutoRefresh seconds={30} />
      <div className="flex flex-col gap-1">
        <div className="flex flex-wrap items-baseline gap-x-4 gap-y-1">
          <h1 className="text-xl font-semibold">{t.title}</h1>
          <Link href={`/${locale}/alerts`} className="text-sm text-sky-700 hover:underline dark:text-sky-400">
            {dict.alertsPage.title}
          </Link>
        </div>
        <p className="text-sm opacity-70">{t.note}</p>
      </div>
      <Suspense fallback={<div className="h-64 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
        <Status locale={locale} t={t} units={dict.alertsPage.dur} />
      </Suspense>
    </div>
  );
}

async function Status({ locale, t, units }: { locale: Locale; t: T; units: Dur }) {
  const now = await nowSeconds();
  const { ingest, disks, tables, freshness } = await loadStatus();
  const int = new Intl.NumberFormat(locale);
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 1 });
  const abs = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "short", hourCycle: "h23" });
  const dur = (sec: number) => formatDuration(sec, units);
  const state = ingest && ingestState(ingest);
  const growth = tables && growthPerDay(tables);

  const checks: Check[] = [
    { label: t.database, text: ingest ? t.dbOk : t.overall.down, bad: !ingest },
    { label: t.ingest, text: state ? t.ingestStates[state] : t.unread, bad: state !== "ok" && state !== "none" },
    ...(disks?.map((d) => {
      const low = diskBelow(d, DISK_LOW);
      const free = t.diskFree.replace("{free}", formatBytes(d.free, locale)).replace("{total}", formatBytes(d.total, locale)).replace("{pct}", pct.format(freePct(d) / 100));
      return { label: t.disk.replace("{name}", d.name), text: low ? `${t.diskLow}: ${free}` : free, bad: low };
    }) ?? [{ label: t.disk.replace("{name}", "").trim(), text: t.unread, bad: true }]),
    { label: t.growth, text: !tables ? t.unread : growth === undefined ? t.growthUnknown : t.perDay.replace("{n}", formatBytes(growth, locale)), bad: !tables, note: t.growthNote },
    { label: t.rollup, ...rollupCheck(freshness, t, dur, (s) => abs.format(s * 1000)) },
    { label: t.scheduler, ...schedulerCheck(lastRun(), now, t, dur) },
  ];
  const overall = !ingest ? "down" : state === "stale" ? "degraded" : checks.some((c) => c.bad) ? "attention" : "ok";

  return (
    <>
      <p role="status" className={`text-sm font-medium ${overall === "ok" ? "text-emerald-700 dark:text-emerald-400" : "text-red-600 dark:text-red-400"}`}>
        {t.overall[overall]}
        {!ingest && <span className="block font-normal">{t.dbDown}</span>}
      </p>
      <div className="grid grid-cols-1 gap-4 fit:min-h-0 fit:flex-1 fit:grid-cols-12 fit:gap-3">
        <div className="flex min-w-0 flex-col gap-4 fit:col-span-5 fit:min-h-0 fit:gap-3">
          <FitPanel className={FIT_FIRST} label={t.checks}>
            <section className="flex flex-col gap-2">
              <h2 className="font-semibold">{t.checks}</h2>
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 text-sm">
                {checks.map((c) => (
                  <div key={c.label} className="contents">
                    <dt className="opacity-70">{c.label}</dt>
                    <dd className={`tabular-nums ${c.bad ? bad : ""}`}>
                      {c.text}
                      {c.note && <span className="block text-xs font-normal opacity-60">{c.note}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          </FitPanel>
          <FitPanel label={t.received}>
            <section className="flex flex-col gap-2">
              <h2 className="font-semibold">{t.received}</h2>
              {!ingest ? (
                <p className="text-sm opacity-60">{t.unread}</p>
              ) : (
                <table className="w-full text-sm">
                  <thead>
                    <tr className="bg-black/5 dark:bg-white/5">
                      <th className={th}>{t.signal}</th>
                      <th className={`${th} text-right`}>{t.last}</th>
                      <th className={`${th} text-right`}>{t.rows5m}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {SIGNALS.map((s) => {
                      const row = ingest.signals.find((x) => x.signal === s);
                      return (
                        <tr key={s} className="border-t border-black/10 dark:border-white/10">
                          <th scope="row" className={`${td} text-left font-medium`}>
                            {t.signals[s]}
                          </th>
                          <td className={num}>{row ? t.ago.replace("{d}", dur(row.ago)) : t.never}</td>
                          <td className={num}>{int.format(row?.rows5m ?? 0)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          </FitPanel>
        </div>

        <FitPanel className="fit:col-span-7" label={t.storage}>
          <section className="flex flex-col gap-2">
            <h2 className="font-semibold">{t.storage}</h2>
            {!tables ? (
              <p className="text-sm opacity-60">{t.unread}</p>
            ) : (
              <div className="overflow-x-auto fit:overflow-visible">
                <table className="w-full text-sm">
                  <thead className="bg-background fit:sticky fit:top-0 fit:z-10">
                    <tr className="bg-black/5 dark:bg-white/5">
                      <th className={th}>{t.cols.table}</th>
                      <th className={`${th} text-right`}>{t.cols.rows}</th>
                      <th className={`${th} text-right`}>{t.cols.bytes}</th>
                      <th className={`${th} text-right`}>{t.cols.oldest}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {tables.map((r) => (
                      <tr key={r.name} className="border-t border-black/10 dark:border-white/10">
                        <th scope="row" className={`${td} text-left font-mono text-xs font-normal wrap-anywhere`}>
                          {r.name}
                        </th>
                        <td className={num}>{int.format(r.rows)}</td>
                        <td className={num}>{formatBytes(r.bytes, locale)}</td>
                        <td className={num}>{r.oldest ? abs.format(r.oldest * 1000) : "–"}</td>
                      </tr>
                    ))}
                    <tr className="border-t border-black/10 font-medium dark:border-white/10">
                      <th scope="row" className={`${td} text-left`}>
                        {t.total}
                      </th>
                      <td className={num}>{int.format(tables.reduce((n, r) => n + r.rows, 0))}</td>
                      <td className={num}>{formatBytes(tables.reduce((n, r) => n + r.bytes, 0), locale)}</td>
                      <td />
                    </tr>
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </FitPanel>
      </div>
    </>
  );
}

function rollupCheck(f: Freshness | undefined, t: T, dur: (sec: number) => string, time: (sec: number) => string): Omit<Check, "label"> {
  const state = rollupState(f);
  const text = { unread: t.unread, idle: t.rollupIdle, missing: t.rollupMissing, lag: t.rollupLag, ok: t.rollupOk }[state];
  return { text: f ? text.replace("{d}", dur(f.raw - f.rollup)).replace("{t}", time(f.rollup)) : text, bad: state !== "idle" && state !== "ok" };
}

function schedulerCheck(run: SchedulerRun | undefined, now: number, t: T, dur: (sec: number) => string): Omit<Check, "label"> {
  if (!run) return { text: t.schedulerNever };
  const state = schedulerState(run, now);
  const text = { never: t.schedulerNever, failed: t.schedulerFailed, late: t.schedulerLate, ok: t.schedulerOk }[state];
  return { text: text.replace("{d}", dur(now - run.at / 1000)).replace("{s}", String(run.everySec)).replace("{ms}", String(run.ms)), bad: state !== "ok" };
}
