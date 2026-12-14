import type { Metadata } from "next";
import { Suspense } from "react";
import Link from "next/link";
import AutoRefresh from "@/components/auto-refresh";
import { query } from "@/lib/clickhouse";
import type { Locale } from "@/i18n/config";
import { getDictionary, getLocale, type Dictionary } from "@/i18n/dictionary";
import { loadInstances, loadRules } from "../_dashboard/overview";
import { buildGraph, parseRange, RANGES, type DbRow, type EdgeRow, type LostRow, type Range } from "./graph";
import TopologyMap from "./map";

export async function generateMetadata(): Promise<Metadata> {
  const { topology, common } = await getDictionary();
  return { title: `${topology.title} · ${common.appName}` };
}

export default async function Page({ searchParams }: PageProps<"/[lang]/topology">) {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.topology;
  return (
    // PC screens (the `fit` variant): legend, map and the selection card on top, the edge and service tables scroll inside their panel.
    <div data-fit-screen className="flex flex-col gap-4 fit:h-full fit:gap-3">
      <AutoRefresh seconds={10} />
      <Suspense fallback={<h1 className="text-xl font-semibold">{t.title}</h1>}>
        {searchParams.then((sp) => {
          const range = parseRange(sp.range);
          return (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-baseline gap-x-3">
                  <h1 className="text-xl font-semibold">{t.title}</h1>
                  <p className="text-xs text-black/60 dark:text-white/60">{t.window[range]}</p>
                </div>
                <nav aria-label={t.range} className="flex rounded-md border border-black/10 text-sm dark:border-white/10">
                  {(Object.keys(RANGES) as Range[]).map((r) => (
                    <Link
                      key={r}
                      href={`/${locale}/topology?range=${r}`}
                      aria-current={r === range ? "page" : undefined}
                      className={`px-3 py-1 ${r === range ? "bg-black/10 font-medium dark:bg-white/15" : "opacity-70 hover:opacity-100"}`}
                    >
                      {t.ranges[r]}
                    </Link>
                  ))}
                </nav>
              </div>
              <Suspense key={range} fallback={<div className="h-80 animate-pulse rounded-lg bg-black/5 dark:bg-white/10" />}>
                <Topology range={range} locale={locale} t={t} />
              </Suspense>
            </>
          );
        })}
      </Suspense>
    </div>
  );
}

async function Topology({ range, locale, t }: { range: Range; locale: Locale; t: Dictionary["topology"] }) {
  const seconds = RANGES[range];
  // Windows lag 10s like the dashboard: spans arrive only after they finish.
  const [rows, dbRows, lost, instances, rules] = await Promise.all([
    // Callee-side edge stats: each Server span joined to its parent span (any kind, usually the caller's Client span).
    // No parent in the window = an entry call (source ''). The parent side gets 60s extra since a parent starts before
    // its child; only parent ids the callees reference are kept, so the join stays small (~40ms at 1h on the sample).
    query<EdgeRow>(
      `WITH callee AS (
         SELECT TraceId, ParentSpanId, ServiceName, Duration, StatusCode FROM otel_traces
         WHERE Timestamp >= now() - {s:UInt32} - 10 AND Timestamp < now() - 10 AND SpanKind = 'Server')
       SELECT p.ServiceName AS source, c.ServiceName AS target, grouping(source) AS total,
         count() AS n, countIf(c.StatusCode = 'Error') AS e, quantile(0.95)(c.Duration) / 1e6 AS p95
       FROM callee AS c LEFT JOIN (
         SELECT TraceId, SpanId, ServiceName FROM otel_traces
         WHERE Timestamp >= now() - {s:UInt32} - 70 AND Timestamp < now() - 10
           AND SpanId IN (SELECT ParentSpanId FROM callee)) AS p
       ON c.TraceId = p.TraceId AND c.ParentSpanId = p.SpanId
       GROUP BY GROUPING SETS ((source, target), (target))`,
      { s: seconds },
    ),
    // DB calls are Client spans with db.system (nested ORM/Internal spans would double count).
    // In-memory databases get a random name per process; grouping by it would split one logical DB per instance.
    query<DbRow>(
      `SELECT ServiceName AS source, SpanAttributes['db.system'] AS system,
         if(SpanAttributes['db.connection_string'] LIKE '%:mem:%', '',
            if(SpanAttributes['db.namespace'] != '', SpanAttributes['db.namespace'], SpanAttributes['db.name'])) AS db,
         count() AS n, countIf(StatusCode = 'Error') AS e, quantile(0.95)(Duration) / 1e6 AS p95
       FROM otel_traces
       WHERE Timestamp >= now() - {s:UInt32} - 10 AND Timestamp < now() - 10 AND SpanKind = 'Client' AND system != ''
       GROUP BY source, system, db`,
      { s: seconds },
    ),
    // Client calls that never produced a callee Server span (DNS failure, refused, timeout) are invisible above.
    // The child side is open-ended (children start after their parent); its target comes from the caller's attributes.
    query<LostRow>(
      `SELECT ServiceName AS source, coalesce(nullIf(SpanAttributes['peer.service'], ''),
           nullIf(SpanAttributes['server.address'], ''), SpanAttributes['net.peer.name']) AS target,
         count() AS n, countIf(StatusCode = 'Error') AS e, quantile(0.95)(Duration) / 1e6 AS p95
       FROM otel_traces
       WHERE Timestamp >= now() - {s:UInt32} - 10 AND Timestamp < now() - 10 AND SpanKind = 'Client'
         AND SpanAttributes['db.system'] = '' AND target != ''
         AND SpanId NOT IN (SELECT ParentSpanId FROM otel_traces
           WHERE Timestamp >= now() - {s:UInt32} - 10 AND SpanKind = 'Server' AND ParentSpanId != '')
       GROUP BY source, target`,
      { s: seconds },
    ),
    loadInstances(seconds),
    loadRules(),
  ]);
  const { nodes, edges } = buildGraph(rows, dbRows, instances, seconds, lost, rules);
  if (nodes.length === 0) return <p className="py-8 text-center text-sm opacity-60">{t.noData}</p>;
  return <TopologyMap nodes={nodes} edges={edges} locale={locale} t={t} />;
}
