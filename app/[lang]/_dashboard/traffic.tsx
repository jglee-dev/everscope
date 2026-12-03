import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { query } from "@/lib/clickhouse";
import LineChart from "@/app/[lang]/services/[service]/_charts/line-chart";
import { serviceColor } from "@/lib/service-color";

const STEP = 30;

type Row = { service: string; t: number; n: number; errors: number; p95: number };

/** Per-service TPS, p95 and errors over the last 30 min, one series per service. */
export default async function TrafficPanel({ locale, t }: { locale: Locale; t: Dictionary["traffic"] }) {
  // end_t is the start of the last bucket that closed 10s+ ago (spans arrive after they finish), so partial buckets are excluded. WITH FILL fills per service.
  const rows = await query<Row>(
    `WITH intDiv(toUnixTimestamp(now()) - 10, {step:UInt32}) * {step:UInt32} AS end_t
     SELECT ServiceName AS service, intDiv(toUnixTimestamp(Timestamp), {step:UInt32}) * {step:UInt32} AS t,
            count() AS n, countIf(StatusCode = 'Error') AS errors, quantile(0.95)(Duration) / 1e6 AS p95
     FROM otel_traces
     WHERE SpanKind = 'Server' AND Timestamp >= toDateTime(end_t - 1800) AND Timestamp < toDateTime(end_t)
     GROUP BY service, t
     ORDER BY service, t WITH FILL FROM end_t - 1800 TO end_t STEP {step:UInt32}`,
    { step: STEP },
  );

  const byService = new Map<string, Row[]>();
  for (const r of rows) byService.set(r.service, [...(byService.get(r.service) ?? []), r]);
  const services = [...byService.keys()].sort();
  const times = byService.get(services[0])?.map((r) => r.t) ?? [];
  const series = (f: (r: Row) => number) =>
    services.map((name) => ({ name, className: serviceColor(name).stroke, values: byService.get(name)!.map(f) }));
  const labels = { avg: t.avg, max: t.max };
  const chart = { times, locale, labels, fill: true, legend: false, className: "h-44 [@media(min-width:80rem)_and_(min-height:760px)]:h-full rounded-lg border border-black/10 px-3 py-2 dark:border-white/10" };

  return (
    <section aria-labelledby="traffic-heading" className="flex shrink-0 flex-col gap-1.5 [@media(min-width:80rem)_and_(min-height:760px)]:h-[clamp(7.5rem,22vh-3rem,14rem)]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <h2 id="traffic-heading" className="text-sm font-semibold">{t.heading}</h2>
        {/* One legend for all three charts; colours match the X-View legend. */}
        <ul aria-label={t.legend} className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs opacity-80">
          {services.map((name) => (
            <li key={name} className="flex items-center gap-1">
              <svg width="12" height="4" aria-hidden="true">
                <line x1="0" y1="2" x2="12" y2="2" strokeWidth="3" className={serviceColor(name).stroke} />
              </svg>
              {name}
            </li>
          ))}
        </ul>
      </div>
      {!rows.some((r) => r.n > 0) ? (
        <p className="text-sm opacity-60">{t.noData}</p>
      ) : (
        <div className="grid min-h-0 flex-1 gap-3 sm:grid-cols-3">
          <LineChart title={t.tpsChart} {...chart} series={series((r) => r.n / STEP)} />
          {/* Empty buckets have no latency: NaN leaves a gap instead of dropping to 0. */}
          <LineChart title={t.p95Chart} {...chart} series={series((r) => (r.n ? r.p95 : NaN))} />
          <LineChart title={t.errorsChart} {...chart} series={series((r) => (r.errors * 60) / STEP)} />
        </div>
      )}
    </section>
  );
}
