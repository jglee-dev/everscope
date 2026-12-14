import Link from "next/link";
import { ERROR_LIMITS, errorSearch, ranges, sparkPoints, STATUS_FILTERS, type ErrorParams, type ErrorState } from "@/lib/errors";
import { serviceColor } from "@/lib/service-color";
import type { Dictionary } from "@/i18n/dictionary";
import WindowPicker from "@/components/window-picker";

type T = Dictionary["errors"];

/** Range buttons; `base` is the page path, the rest of the view (scope, search, sort) is kept. A range button drops an absolute window. */
export function RangeNav({ base, p, t, locale, tt }: { base: string; p: ErrorParams; t: T; locale: string; tt: Dictionary["time"] }) {
  return (
    <div className="flex items-center gap-2">
      <WindowPicker w={p.w} limits={ERROR_LIMITS} locale={locale} t={tt} />
      <nav aria-label={t.range} className="flex rounded-md border border-black/10 text-sm dark:border-white/10">
        {ranges.map((r) => {
          const on = r === p.range && !p.w.absolute;
          return (
            <Link
              key={r}
              href={`${base}${errorSearch(p, { range: r, w: undefined })}`}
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

/** Current service / instance scope as removable chips. */
export function ScopeChips({ base, p, t }: { base: string; p: ErrorParams; t: T }) {
  if (!p.service) return null;
  const chip = "flex items-center gap-1 rounded-full border py-0.5 pl-2.5 pr-1";
  const x = "rounded-full px-1.5 leading-5 opacity-70 hover:bg-black/10 hover:opacity-100 dark:hover:bg-white/15";
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="opacity-70">{t.scope}:</span>
      <span className={`${chip} border-black/15 dark:border-white/20`}>
        <ServiceDot name={p.service} />
        <span className="font-medium break-all">{p.service}</span>
        <Link href={`${base}${errorSearch(p, { service: undefined, instances: [] })}`} aria-label={t.clearScope} title={t.clearScope} className={x}>
          ✕
        </Link>
      </span>
      {p.instances.map((id) => (
        <span key={id} className={`${chip} border-sky-300 bg-sky-50 dark:border-sky-700 dark:bg-sky-950/40`}>
          <span className="font-mono font-medium break-all">{id}</span>
          <Link
            href={`${base}${errorSearch(p, { instances: p.instances.filter((i) => i !== id) })}`}
            aria-label={t.removeInstance.replace("{id}", id)}
            title={t.removeInstance.replace("{id}", id)}
            className={x}
          >
            ✕
          </Link>
        </span>
      ))}
    </div>
  );
}

export function ServiceDot({ name }: { name: string }) {
  return (
    <svg width="8" height="8" aria-hidden="true" className="shrink-0">
      {/* A thick stroke draws the dot, so it reuses the palette's literal stroke classes (Tailwind sees only literals). */}
      <circle cx="4" cy="4" r="2" fill="none" strokeWidth="4" className={serviceColor(name).stroke} />
    </svg>
  );
}

export function NewBadge({ t }: { t: T }) {
  return (
    <span title={t.newHint} className="rounded px-1.5 py-0.5 text-xs font-medium bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
      {t.isNew}
    </span>
  );
}

/** Decorative trend line; the numbers are in the row. */
export function Sparkline({ counts }: { counts: number[] }) {
  return (
    <svg width="96" height="20" viewBox="0 0 96 20" aria-hidden="true" className="overflow-visible">
      <polyline points={sparkPoints(counts, 96, 20)} fill="none" strokeWidth="1.25" strokeLinejoin="round" className="stroke-red-500 dark:stroke-red-400" />
    </svg>
  );
}

const STATE_CLASS: Record<ErrorState, string> = {
  open: "bg-sky-100 text-sky-900 dark:bg-sky-950/60 dark:text-sky-200",
  resolved: "bg-emerald-100 text-emerald-900 dark:bg-emerald-950/60 dark:text-emerald-200",
  regressed: "bg-red-100 text-red-900 dark:bg-red-950/60 dark:text-red-200",
  ignored: "bg-black/10 text-black/70 dark:bg-white/15 dark:text-white/70",
};

export function StatusBadge({ state, t }: { state: ErrorState; t: T }) {
  return (
    <span title={state === "regressed" ? t.regressedHint : undefined} className={`whitespace-nowrap rounded px-1.5 py-0.5 text-xs font-medium ${STATE_CLASS[state]}`}>
      {t.states[state]}
    </span>
  );
}

/** ?status= tabs on the list; the rest of the view is kept. */
export function StatusNav({ base, p, t }: { base: string; p: ErrorParams; t: T }) {
  return (
    <nav aria-label={t.statusCol} className="flex gap-1 text-sm">
      {STATUS_FILTERS.map((f) => (
        <Link
          key={f}
          href={`${base}${errorSearch(p, { status: f })}`}
          aria-current={f === p.status ? "page" : undefined}
          className={`border-b-2 px-2 py-1 ${f === p.status ? "border-sky-500 font-medium" : "border-transparent opacity-70 hover:opacity-100"}`}
        >
          {t.filters[f]}
        </Link>
      ))}
    </nav>
  );
}
