import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import { query } from "@/lib/clickhouse";
import { getDictionary, getLocale } from "@/i18n/dictionary";

const BUCKETS = 30; // 10s buckets over 5 minutes

type Stats = { name: string; count: number; tps: number; avgMs: number; p95Ms: number; errorPct: number };
type Bucket = { name: string; ago: number; c: number };

export async function generateMetadata(): Promise<Metadata> {
  const { services } = await getDictionary();
  return { title: `${services.title} · everscope` };
}

export default async function Page() {
  const { services: t } = await getDictionary();
  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">{t.title}</h1>
        <p className="text-sm text-black/60 dark:text-white/60">{t.window}</p>
      </div>
      <Suspense fallback={<Skeleton />}>
        <ServiceTable />
      </Suspense>
      <AutoRefresh seconds={10} />
    </div>
  );
}

async function ServiceTable() {
  const [locale, { common, services: t }] = await Promise.all([getLocale(), getDictionary()]);
  const where = "Timestamp >= now() - INTERVAL 5 MINUTE AND SpanKind = 'Server'";
  const [stats, buckets] = await Promise.all([
    query<Stats>(`
      SELECT ServiceName AS name, count() AS count, count() / 300 AS tps,
             avg(Duration) / 1e6 AS avgMs, quantile(0.95)(Duration) / 1e6 AS p95Ms,
             countIf(StatusCode = 'Error') * 100 / count() AS errorPct
      FROM otel_traces WHERE ${where}
      GROUP BY name ORDER BY name`),
    // Bucket index relative to ClickHouse's now() so app/DB clock skew can't shift the sparkline.
    // Lagged by 10s: spans arrive only after they finish (plus exporter batching), so the newest 10s is always short.
    query<Bucket>(`
      SELECT ServiceName AS name, least(intDiv(dateDiff('second', Timestamp, now() - 10), 10), ${BUCKETS - 1}) AS ago, count() AS c
      FROM otel_traces
      WHERE Timestamp >= now() - ${BUCKETS * 10 + 10} AND Timestamp < now() - 10 AND SpanKind = 'Server'
      GROUP BY name, ago`),
  ]);

  if (stats.length === 0) return <p className="py-12 text-center text-black/60 dark:text-white/60">{common.noData}</p>;

  const series = new Map<string, number[]>();
  for (const b of buckets) {
    const s = series.get(b.name) ?? series.set(b.name, Array(BUCKETS).fill(0)).get(b.name)!;
    s[BUCKETS - 1 - b.ago] = b.c / 10;
  }
  const n1 = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const n0 = new Intl.NumberFormat(locale, { maximumFractionDigits: 0 });
  const pct = new Intl.NumberFormat(locale, { style: "percent", maximumFractionDigits: 2 });

  return (
    <div className="overflow-x-auto rounded-lg border border-black/10 dark:border-white/10">
      <table className="w-full text-sm">
        <thead className="bg-black/5 dark:bg-white/5 text-left">
          <tr>
            <th className="px-3 py-2">{t.service}</th>
            <th className="px-3 py-2 text-right">{t.tps}</th>
            <th className="px-3 py-2 text-right">{t.avg}</th>
            <th className="px-3 py-2 text-right">{t.p95}</th>
            <th className="px-3 py-2 text-right">{t.errorRate}</th>
            <th className="px-3 py-2 text-right">{t.count}</th>
            <th className="px-3 py-2">{t.trend}</th>
          </tr>
        </thead>
        <tbody>
          {stats.map((s) => {
            const highErr = s.errorPct > 1;
            const slow = s.p95Ms > 1000;
            return (
              <tr key={s.name} className="border-t border-black/10 dark:border-white/10">
                <td className="px-3 py-2 font-medium">
                  <Link href={`/${locale}/services/${encodeURIComponent(s.name)}`} className="hover:underline">
                    {s.name}
                  </Link>
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{n1.format(s.tps)}</td>
                <td className="px-3 py-2 text-right tabular-nums">{n0.format(s.avgMs)}</td>
                <td className={`px-3 py-2 text-right tabular-nums ${slow ? "text-amber-600 dark:text-amber-400 font-semibold" : ""}`}>
                  {n0.format(s.p95Ms)}
                  {slow && <Badge className="bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">{t.slow}</Badge>}
                </td>
                <td className={`px-3 py-2 text-right tabular-nums ${highErr ? "text-red-600 dark:text-red-400 font-semibold" : ""}`}>
                  {pct.format(s.errorPct / 100)}
                  {highErr && <Badge className="bg-red-100 text-red-800 dark:bg-red-900/40 dark:text-red-300">{t.highErrors}</Badge>}
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{n0.format(s.count)}</td>
                <td className="px-3 py-2">
                  <Sparkline values={series.get(s.name) ?? []} />
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function Badge({ className, children }: { className: string; children: React.ReactNode }) {
  return <span className={`ml-2 rounded px-1.5 py-0.5 text-xs font-medium ${className}`}>{children}</span>;
}

function Sparkline({ values }: { values: number[] }) {
  const w = 120, h = 28;
  const max = Math.max(...values, 0.0001);
  const points = values.map((v, i) => `${(i / (values.length - 1)) * w},${h - 2 - (v / max) * (h - 4)}`).join(" ");
  return (
    // Decorative: the TPS column already carries the number for screen readers.
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} aria-hidden="true" className="text-sky-600 dark:text-sky-400">
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} />
    </svg>
  );
}

function Skeleton() {
  return (
    <div className="space-y-2 animate-pulse">
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-10 rounded bg-black/5 dark:bg-white/10" />
      ))}
    </div>
  );
}
