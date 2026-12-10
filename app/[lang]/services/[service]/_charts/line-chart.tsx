import type { Locale } from "@/i18n/config";
import ChartZoom from "@/components/chart-zoom";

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
  fill = false,
  legend = true,
  zoom,
  className = "rounded-lg border border-black/10 dark:border-white/10 p-4",
}: {
  title: string;
  times: number[];
  series: Series[];
  locale: Locale;
  labels: { avg: string; max: string };
  /** viewBox width: set it near the rendered px width so tick text stays readable in narrow cells. */
  width?: number;
  /**
   * Fill the figure's height (the figure must get one from `className`): lines stretch to the box while
   * tick labels stay at a fixed 11px, so the chart stays legible at any size.
   */
  fill?: boolean;
  /** Show the per-series legend in the caption (off when a shared legend is shown elsewhere). */
  legend?: boolean;
  /** `fill` charts only: drag across the plot to open the page with ?from=&to= of that span; the value is the hint text. */
  zoom?: string;
  /** Replaces the figure's default border/padding classes. */
  className?: string;
}) {
  const num = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  // Ticks need the date when the chart crosses midnight (24h/7d), or the same clock time appears twice.
  const multiDay = times.length > 1 && new Date(times[0] * 1000).toDateString() !== new Date(times[times.length - 1] * 1000).toDateString();
  const time = new Intl.DateTimeFormat(locale, {
    ...(multiDay && { month: "numeric", day: "numeric" }),
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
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

  const path = (vs: number[], px: (i: number) => number, py: (v: number) => number) =>
    // Start a new subpath (M) after every gap.
    vs.map((v, i) => (Number.isFinite(v) ? `${Number.isFinite(vs[i - 1]) ? "L" : "M"}${px(i)},${py(v)}` : "")).join("");

  return (
    <figure className={fill ? `flex min-h-0 flex-col ${className}` : className}>
      <figcaption className={`flex flex-wrap items-center gap-x-4 gap-y-1 text-sm ${fill ? "mb-1" : "mb-2"}`}>
        <span className="font-medium">{title}</span>
        {legend && series.map((s) => (
          <span key={s.name} className="flex items-center gap-1 text-xs opacity-80">
            <svg width="12" height="4" aria-hidden="true">
              <line x1="0" y1="2" x2="12" y2="2" strokeWidth="3" className={s.className} />
            </svg>
            {s.name}
          </span>
        ))}
      </figcaption>
      {fill ? (
        <Filled title={`${title}. ${summary}`} times={times} xTicks={xTicks} time={time} num={num} yMax={yMax} zoom={zoom}>
          {series.map((s) => (
            <path
              key={s.name}
              fill="none"
              strokeWidth="1.5"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
              className={s.className}
              d={path(s.values, (i) => (i / Math.max(1, times.length - 1)) * 100, (v) => 100 - (v / yMax) * 100)}
            />
          ))}
        </Filled>
      ) : (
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
              d={path(s.values, x, y)}
            />
          ))}
        </svg>
      )}
    </figure>
  );
}

// Label rows are 14px tall; the plot is inset by half a row so the y labels center on their grid lines.
function Filled({ title, times, xTicks, time, num, yMax, zoom, children }: {
  title: string;
  times: number[];
  xTicks: number[];
  time: Intl.DateTimeFormat;
  num: Intl.NumberFormat;
  yMax: number;
  zoom?: string;
  children: React.ReactNode;
}) {
  const plot = "absolute inset-x-0 top-[7px] h-[calc(100%-14px)]";
  const svg = (
    <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 size-full overflow-visible">
      {[0, 50, 100].map((y) => (
        <line key={y} x1="0" x2="100" y1={y} y2={y} vectorEffect="non-scaling-stroke" className="stroke-black/10 dark:stroke-white/10" />
      ))}
      {children}
    </svg>
  );
  return (
    <div role="img" aria-label={title} className="grid min-h-0 flex-1 grid-cols-[auto_minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] gap-x-1.5 text-[11px] leading-[14px] tabular-nums">
      <div className="flex flex-col justify-between text-right opacity-60">
        {[1, 0.5, 0].map((f) => <span key={f}>{num.format(yMax * f)}</span>)}
      </div>
      <div className="relative">
        {/* The plot box: x 0..100% spans times[0]..times[last], which is all the zoom wrapper needs. */}
        {zoom && times.length > 1 ? (
          <ChartZoom t0={times[0]} t1={times[times.length - 1]} hint={zoom} className={plot}>{svg}</ChartZoom>
        ) : (
          <div className={plot}>{svg}</div>
        )}
      </div>
      <div className="col-start-2 flex justify-between opacity-60">
        {times.length > 0 && xTicks.map((i, k) => <span key={k}>{time.format(times[i] * 1000)}</span>)}
      </div>
    </div>
  );
}
