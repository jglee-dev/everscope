// Pieces shared by the calls list and detail pages (Server Components).
import Link from "next/link";
import { CALL_LIMITS, CALL_RANGES, callSearch, type CallParams, type CallRange } from "@/lib/calls";
import type { Dictionary } from "@/i18n/dictionary";
import WindowPicker from "@/components/window-picker";

export type T = Dictionary["calls"];

export const th = "px-3 py-2 text-right font-medium whitespace-nowrap";
export const td = "px-3 py-2 text-right tabular-nums whitespace-nowrap";
export const tableBox = "overflow-x-auto rounded-lg border border-black/10 dark:border-white/10";
export const chip = "rounded bg-black/5 px-1.5 py-0.5 text-xs dark:bg-white/10";
export const errText = "font-semibold text-red-600 dark:text-red-400";

/** base = the page path; every link keeps the other params. A range button drops an absolute window. */
export function RangeNav({ p, base, t, locale, tt }: { p: CallParams; base: string; t: T; locale: string; tt: Dictionary["time"] }) {
  return (
    <div className="flex items-center gap-2">
      <WindowPicker w={p.w} limits={CALL_LIMITS} locale={locale} t={tt} />
      <nav aria-label={t.range} className="flex rounded-md border border-black/10 text-sm dark:border-white/10">
        {(Object.keys(CALL_RANGES) as CallRange[]).map((r) => {
          const on = r === p.range && !p.w.absolute;
          return (
            <Link
              key={r}
              href={`${base}${callSearch(p, { range: r, w: undefined })}`}
              aria-current={on ? "page" : undefined}
              className={`px-3 py-1 ${on ? "bg-black/10 font-medium dark:bg-white/15" : "opacity-70 hover:opacity-100"}`}
            >
              {t.ranges[r]}
            </Link>
          );
        })}
      </nav>
    </div>
  );
}

export function ScopeLine({ p, base, t }: { p: CallParams; base: string; t: T }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="opacity-70">{t.scope}:</span>
      {p.service ? (
        <>
          <span className="rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 font-medium dark:border-sky-700 dark:bg-sky-950/40">
            {p.service}
          </span>
          {p.instances.map((i) => (
            <span key={i} className="rounded-full border border-black/15 px-2 py-0.5 font-mono dark:border-white/20">
              {i}
            </span>
          ))}
          <Link href={`${base}${callSearch(p, { service: undefined, instances: [] })}`} className="text-sky-600 hover:underline dark:text-sky-400">
            {t.clearScope}
          </Link>
        </>
      ) : (
        <span>{t.allServices}</span>
      )}
    </p>
  );
}

/** Compact 2xx/3xx/4xx/5xx counts; zero classes are dimmed. */
export function StatusClasses({ r }: { r: { c2: number; c3: number; c4: number; c5: number } }) {
  const cls = [
    ["2xx", r.c2, "text-emerald-700 dark:text-emerald-400"],
    ["3xx", r.c3, "text-sky-700 dark:text-sky-400"],
    ["4xx", r.c4, "text-amber-700 dark:text-amber-400"],
    ["5xx", r.c5, "text-red-700 dark:text-red-400"],
  ] as const;
  return (
    <span className="inline-flex gap-2 text-xs tabular-nums">
      {cls.map(([k, n, c]) => (
        <span key={k} className={n ? c : "opacity-40"}>
          {k} {n}
        </span>
      ))}
    </span>
  );
}
