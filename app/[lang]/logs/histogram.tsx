import { query } from "@/lib/clickhouse";
import { buildWhere, RANGES, type LogFilters } from "@/lib/logs";
import { windowStep } from "@/lib/time-window";
import { levelOf, levels, type Level } from "@/lib/severity";
import type { Locale } from "@/i18n/config";
import type { LogStrings } from "./log-row";

// Bar fills per level; the legend and aria-label carry the level names, so color is not the only signal.
const fill: Record<Level, string> = {
  trace: "fill-zinc-300 dark:fill-zinc-600",
  debug: "fill-zinc-400 dark:fill-zinc-500",
  info: "fill-sky-500 dark:fill-sky-400",
  warn: "fill-amber-500 dark:fill-amber-400",
  error: "fill-red-500 dark:fill-red-400",
  fatal: "fill-red-800 dark:fill-red-300",
};
const stackOrder = [...levels].reverse(); // most severe at the bottom, where it is easiest to see

type Row = { t: number; sev: number; n: number; now: number };

export default async function Histogram({ filters, locale, t }: { filters: LogFilters; locale: Locale; t: LogStrings }) {
  const { w } = filters;
  const step = windowStep(w, RANGES[filters.range].step);
  const { where, params } = buildWhere(filters, { paging: false });
  const rows = await query<Row>(
    `SELECT intDiv(toUnixTimestamp(Timestamp), {step:UInt32}) * {step:UInt32} AS t, SeverityNumber AS sev, count() AS n,
            toUnixTimestamp(now()) AS now
     FROM otel_logs WHERE ${where} GROUP BY t, sev`,
    { ...params, step },
  );
  if (rows.length === 0) return null; // the table below shows the empty state

  // Relative: on ClickHouse's clock; absolute: the window (its last bucket starts before `to`).
  const last = w.absolute ? w.to - 1 : rows[0].now;
  const end = Math.floor(last / step) * step;
  const start = Math.floor((last + 1 - w.seconds) / step) * step;
  const buckets = new Map<number, Record<Level, number>>();
  for (let b = start; b <= end; b += step) buckets.set(b, { trace: 0, debug: 0, info: 0, warn: 0, error: 0, fatal: 0 });
  const totals: Record<Level, number> = { trace: 0, debug: 0, info: 0, warn: 0, error: 0, fatal: 0 };
  for (const r of rows) {
    const level = levelOf(r.sev);
    const b = buckets.get(r.t);
    if (b) b[level] += r.n;
    totals[level] += r.n;
  }

  const num = new Intl.NumberFormat(locale);
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const max = Math.max(1, ...[...buckets.values()].map((c) => levels.reduce((s, l) => s + c[l], 0)));
  const present = levels.filter((l) => totals[l] > 0);
  const label = t.volumeLabel
    .replace("{range}", w.absolute ? `${clock.format(w.from * 1000)}–${clock.format(w.to * 1000)}` : t.ranges[filters.range])
    .replace("{counts}", present.map((l) => `${num.format(totals[l])} ${t.levels[l]}`).join(", "));
  const W = 10; // viewBox units per bucket
  const H = 100;

  return (
    <section className="shrink-0 rounded-lg border border-black/10 p-4 fit:px-3 fit:py-2 dark:border-white/10">
      <div className="mb-2 fit:mb-1 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-medium">{t.volume}</h2>
        <ul className="flex flex-wrap gap-3 text-xs">
          {present.map((l) => (
            <li key={l} className="inline-flex items-center gap-1.5">
              <svg viewBox="0 0 10 10" className="size-2.5" aria-hidden="true">
                <rect width="10" height="10" rx="2" className={fill[l]} />
              </svg>
              {t.levels[l]} {num.format(totals[l])}
            </li>
          ))}
        </ul>
      </div>
      <div className="flex gap-2">
        <span className="w-10 text-right text-xs tabular-nums opacity-60">{num.format(max)}</span>
        <div className="min-w-0 flex-1">
          <svg
            role="img"
            aria-label={label}
            viewBox={`0 0 ${buckets.size * W} ${H}`}
            preserveAspectRatio="none"
            className="h-24 w-full border-b fit:h-[clamp(3rem,8vh,6rem)] border-black/10 dark:border-white/10"
          >
            {[...buckets].map(([b, counts], i) => {
              let y = H;
              return (
                <g key={b}>
                  <title>
                    {`${clock.format(b * 1000)} · ${levels
                      .filter((l) => counts[l])
                      .map((l) => `${t.levels[l]} ${num.format(counts[l])}`)
                      .join(", ")}`}
                  </title>
                  {stackOrder.map((l) => {
                    if (!counts[l]) return null;
                    const h = (counts[l] / max) * H;
                    y -= h;
                    return <rect key={l} x={i * W + 1} y={y} width={W - 2} height={h} className={fill[l]} />;
                  })}
                </g>
              );
            })}
          </svg>
          <div className="flex justify-between text-xs tabular-nums opacity-60">
            <span>{clock.format(start * 1000)}</span>
            <span>{clock.format(end * 1000)}</span>
          </div>
        </div>
      </div>
    </section>
  );
}
