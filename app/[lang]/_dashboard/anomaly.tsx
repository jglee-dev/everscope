import { query } from "@/lib/clickhouse";
import { anomalySql, describe, detect, MIN_CALLS, weekRange, weeksNote, type AnomalyRow, type ServiceBaseline } from "@/lib/anomaly";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";

/** Per service: the window vs the same window 1-3 weeks back (one rollup query). Cosmetic: empty if it can't be read. */
export async function loadBaselines(w: { seconds: number; absolute?: boolean; to?: number }, service?: string): Promise<Map<string, ServiceBaseline>> {
  try {
    const s = anomalySql(w, service);
    return new Map(detect(await query<AnomalyRow>(s.sql, s.params), w.seconds).map((b) => [b.service, b]));
  } catch (e) {
    console.error("baseline unavailable", e);
    return new Map();
  }
}

/** "Vs usual" chips: nothing when normal (or unknown), a muted "no baseline", or one warning chip per anomaly. */
export function AnomalyChips({ b, locale, t }: { b?: ServiceBaseline; locale: Locale; t: Dictionary["anomaly"] }) {
  if (!b) return null;
  if (!b.baseline)
    return (
      <span className="shrink-0 text-[11px] opacity-50" title={weekRange(t.noBaselineHint).replace("{n}", String(MIN_CALLS))}>
        {t.noBaseline}
      </span>
    );
  if (!b.anomalies.length) return null;
  const note = weeksNote(b.weeks, locale);
  return (
    <ul aria-label={t.label} className="flex min-w-0 shrink gap-1 overflow-hidden">
      {b.anomalies.map((a) => {
        const { chip, detail } = describe(a, locale);
        return (
          <li
            key={a.kind}
            title={`${t.label} · ${detail}\n${note}`}
            className="truncate rounded bg-amber-100 px-1.5 text-[11px] leading-4 font-medium whitespace-nowrap text-amber-900 dark:bg-amber-950/60 dark:text-amber-200"
          >
            {chip}
            <span className="sr-only">: {detail}</span>
          </li>
        );
      })}
    </ul>
  );
}
