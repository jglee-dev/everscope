import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { query } from "@/lib/clickhouse";
import LineChart from "@/app/[lang]/services/[service]/_charts/line-chart";
import { serviceColor } from "@/lib/service-color";

const STEP = 30;
// ~ rendered px width of one chart in a 3-column row, so 10px tick text renders at about 11px.
const CHART_W = 330;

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

  return (
    <section aria-labelledby="traffic-heading" className="space-y-2">
      <h2 id="traffic-heading" className="text-base font-semibold">{t.heading}</h2>
      {!rows.some((r) => r.n > 0) ? (
        <p className="text-sm opacity-60">{t.noData}</p>
      ) : (
        <div className="grid gap-3 lg:grid-cols-3">
          <LineChart title={t.tpsChart} times={times} locale={locale} labels={labels} width={CHART_W} series={series((r) => r.n / STEP)} />
          {/* Empty buckets have no latency: NaN leaves a gap instead of dropping to 0. */}
          <LineChart title={t.p95Chart} times={times} locale={locale} labels={labels} width={CHART_W} series={series((r) => (r.n ? r.p95 : NaN))} />
          <LineChart title={t.errorsChart} times={times} locale={locale} labels={labels} width={CHART_W} series={series((r) => (r.errors * 60) / STEP)} />
        </div>
      )}
    </section>
  );
}
