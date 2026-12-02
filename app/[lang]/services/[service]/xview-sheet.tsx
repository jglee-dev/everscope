"use client";

import Link from "next/link";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { summarize } from "./xview-summary";

export type Point = { service: string; instance: string; traceId: string; spanId: string; name: string; ts: number; durationMs: number; error: boolean };

type Props = {
  points: Point[];
  locale: Locale;
  t: Dictionary["xview"];
  /** Called once the slide-out has finished; the parent unmounts the sheet then. */
  onClosed: () => void;
};

const MAX_ROWS = 500;
const OUT_MS = 150;
const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k]));
const LINK = "text-blue-600 hover:underline dark:text-blue-400";
const TOGGLE = "rounded border border-zinc-300 px-2 py-0.5 hover:bg-zinc-100 aria-pressed:bg-zinc-900 aria-pressed:text-white dark:border-zinc-700 dark:hover:bg-zinc-800 dark:aria-pressed:bg-zinc-100 dark:aria-pressed:text-zinc-900";

/** Right-hand slide-in panel listing the transactions selected on the X-View (modal dialog). */
export default function XViewSheet({ points, locale, t, onClosed }: Props) {
  const [shown, setShown] = useState(false);
  const [sort, setSort] = useState<"slowest" | "newest">("slowest");
  const panel = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const closing = useRef(false);
  const titleId = useId();
  const sortId = useId();

  // Mount off-screen, then slide in on the next frame; lock page scroll while open.
  useEffect(() => {
    const id = requestAnimationFrame(() => setShown(true));
    closeBtn.current?.focus({ preventScroll: true });
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      cancelAnimationFrame(id);
      document.body.style.overflow = overflow;
    };
  }, []);

  const close = () => {
    if (closing.current) return;
    closing.current = true;
    setShown(false);
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    setTimeout(onClosed, reduce ? 0 : OUT_MS);
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      const f = panel.current!.querySelectorAll<HTMLElement>("a[href], button:not([disabled])");
      const first = f[0];
      const last = f[f.length - 1];
      if (e.shiftKey && (document.activeElement === first || document.activeElement === panel.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };

  const sum = useMemo(() => summarize(points), [points]);
  const rows = useMemo(
    () => [...points].sort(sort === "slowest" ? (a, b) => b.durationMs - a.durationMs : (a, b) => b.ts - a.ts).slice(0, MAX_ROWS),
    [points, sort],
  );
  const numFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const timeFmt = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", fractionalSecondDigits: 3, hourCycle: "h23" });
  const ms = (v: number) => `${numFmt.format(v)} ${t.unitMs}`;

  const stats: [string, string][] = sum
    ? [
        [t.sumTime, `${timeFmt.format(sum.t0)} – ${timeFmt.format(sum.t1)}`],
        [t.sumDuration, `${ms(sum.dMin)} – ${ms(sum.dMax)}`],
        [t.sumErrors, numFmt.format(sum.errors)],
        [t.sumAvg, ms(sum.avg)],
        [t.sumP95, ms(sum.p95)],
      ]
    : [];

  return createPortal(
    <div className="fixed inset-0 z-50">
      <div
        aria-hidden
        onClick={close}
        className={`absolute inset-0 bg-black/40 transition-opacity motion-reduce:transition-none ${shown ? "opacity-100 duration-250 ease-out" : "opacity-0 duration-150 ease-in"}`}
      />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className={`outline-none absolute inset-y-0 right-0 flex w-[min(42rem,92vw)] flex-col bg-white shadow-xl transition-[translate,opacity] motion-reduce:transition-none dark:bg-zinc-950 ${
          shown ? "translate-x-0 opacity-100 duration-250 ease-out" : "translate-x-full opacity-0 duration-150 ease-in"
        }`}
      >
        <div className="flex items-center gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <h2 id={titleId} className="text-base font-semibold">
            {fill(t.sheetTitle, { count: numFmt.format(points.length) })}
          </h2>
          <button
            ref={closeBtn}
            type="button"
            onClick={close}
            aria-label={t.close}
            className="ml-auto rounded px-2 py-1 text-lg leading-none hover:bg-zinc-100 dark:hover:bg-zinc-800"
          >
            <span aria-hidden>×</span>
          </button>
        </div>

        {sum && (
          <dl className="grid grid-cols-2 gap-x-4 gap-y-2 border-b border-zinc-200 px-4 py-3 text-sm sm:grid-cols-5 dark:border-zinc-800">
            {stats.map(([k, v]) => (
              <div key={k} className={k === t.sumTime ? "col-span-2 sm:col-span-5" : undefined}>
                <dt className="text-xs text-zinc-500 dark:text-zinc-400">{k}</dt>
                <dd className={`tabular-nums whitespace-nowrap ${k === t.sumErrors && sum.errors ? "text-red-600 dark:text-red-400" : ""}`}>{v}</dd>
              </div>
            ))}
          </dl>
        )}

        <div className="flex flex-wrap items-center gap-2 px-4 py-2 text-sm">
          <span id={sortId} className="text-zinc-500 dark:text-zinc-400">{t.sortLabel}</span>
          <div role="group" aria-labelledby={sortId} className="flex gap-2">
            {(["slowest", "newest"] as const).map((k) => (
              <button key={k} type="button" aria-pressed={sort === k} onClick={() => setSort(k)} className={TOGGLE}>
                {k === "slowest" ? t.sortSlowest : t.sortNewest}
              </button>
            ))}
          </div>
          {points.length > MAX_ROWS && (
            <span className="text-xs text-zinc-500 dark:text-zinc-400">
              {fill(t.capped, { shown: numFmt.format(MAX_ROWS), count: numFmt.format(points.length) })}
            </span>
          )}
        </div>

        <div className="min-h-0 flex-1 overflow-auto px-4 pb-4">
          {rows.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">{t.none}</p>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="sticky top-0 bg-white text-zinc-500 dark:bg-zinc-950 dark:text-zinc-400">
                <tr className="border-b border-zinc-200 dark:border-zinc-800">
                  <th className="py-1 pr-3 font-medium">{t.colTime}</th>
                  <th className="py-1 pr-3 font-medium">{t.colService}</th>
                  <th className="py-1 pr-3 font-medium">{t.colInstance}</th>
                  <th className="py-1 pr-3 font-medium">{t.colName}</th>
                  <th className="py-1 pr-3 text-right font-medium">{t.colDuration}</th>
                  <th className="py-1 font-medium">{t.colStatus}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.spanId} className="border-b border-zinc-100 dark:border-zinc-900">
                    <td className="py-1 pr-3 whitespace-nowrap tabular-nums">{timeFmt.format(p.ts)}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{p.service}</td>
                    <td className="py-1 pr-3 whitespace-nowrap">{p.instance || t.unknownInstance}</td>
                    <td className="py-1 pr-3 break-all">
                      <Link href={`/${locale}/traces/${p.traceId}`} className={LINK}>
                        {p.name}
                      </Link>
                    </td>
                    <td className="py-1 pr-3 text-right whitespace-nowrap tabular-nums">{ms(p.durationMs)}</td>
                    <td className={`py-1 whitespace-nowrap ${p.error ? "font-medium text-red-600 dark:text-red-400" : ""}`}>
                      {p.error ? t.statusError : t.statusOk}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
