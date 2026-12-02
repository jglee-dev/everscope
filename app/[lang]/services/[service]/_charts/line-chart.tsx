import type { Locale } from "@/i18n/config";

// NaN values mark buckets with no data: drawn as a gap and left out of avg/max.
export type Series = { name: string; className: string; values: number[] };

const H = 180;
const PAD = { left: 48, right: 8, top: 8, bottom: 22 };

/** Multi-series SVG line chart over shared unix-second timestamps. */
export default function LineChart({
  title,
  times,
  series,
  locale,
  labels,
  width: W = 600,
}: {
  title: string;
  times: number[];
  series: Series[];
  locale: Locale;
  labels: { avg: string; max: string };
  /** viewBox width: set it near the rendered px width so tick text stays readable in narrow cells. */
  width?: number;
}) {
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const time = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const finite = (vs: number[]) => vs.filter(Number.isFinite);
  const yMax = Math.max(1e-9, ...series.flatMap((s) => finite(s.values)));
  const x = (i: number) => PAD.left + (i / Math.max(1, times.length - 1)) * (W - PAD.left - PAD.right);
  const y = (v: number) => H - PAD.bottom - (v / yMax) * (H - PAD.top - PAD.bottom);
  const xTicks = [0, Math.floor((times.length - 1) / 2), times.length - 1];

  const summary = series
    .map((s) => {
      const vs = finite(s.values);
      const avg = vs.reduce((a, b) => a + b, 0) / Math.max(1, vs.length);
      return `${s.name}: ${labels.avg} ${num.format(avg)}, ${labels.max} ${num.format(Math.max(0, ...vs))}`;
    })
    .join("; ");

  return (
    <figure className="rounded-lg border border-black/10 dark:border-white/10 p-4">
      <figcaption className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm mb-2">
        <span className="font-medium">{title}</span>
        {series.map((s) => (
          <span key={s.name} className="flex items-center gap-1 text-xs opacity-80">
            <svg width="12" height="4" aria-hidden="true">
              <line x1="0" y1="2" x2="12" y2="2" strokeWidth="3" className={s.className} />
            </svg>
            {s.name}
          </span>
        ))}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-auto" role="img" aria-label={`${title}. ${summary}`}>
        <g className="text-[10px] fill-current opacity-60">
          {[0, 0.5, 1].map((f) => (
            <g key={f}>
              <line
                x1={PAD.left}
                x2={W - PAD.right}
                y1={y(yMax * f)}
                y2={y(yMax * f)}
                className="stroke-black/10 dark:stroke-white/10"
              />
              <text x={PAD.left - 6} y={y(yMax * f) + 3} textAnchor="end">
                {num.format(yMax * f)}
              </text>
            </g>
          ))}
          {times.length > 0 &&
            xTicks.map((i, k) => (
              <text key={k} x={x(i)} y={H - 6} textAnchor={k === 0 ? "start" : k === 2 ? "end" : "middle"}>
                {time.format(times[i] * 1000)}
              </text>
            ))}
        </g>
        {series.map((s) => (
          <path
            key={s.name}
            fill="none"
            strokeWidth="1.5"
            strokeLinejoin="round"
            className={s.className}
            // Start a new subpath (M) after every gap.
            d={s.values
              .map((v, i) => (Number.isFinite(v) ? `${Number.isFinite(s.values[i - 1]) ? "L" : "M"}${x(i)},${y(v)}` : ""))
              .join("")}
          />
        ))}
      </svg>
    </figure>
  );
}
