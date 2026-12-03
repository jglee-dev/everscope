import type { NextRequest } from "next/server";
import { query } from "@/lib/clickhouse";
import { INSTANCE_COL, parseScope, scopeWhere } from "@/lib/scope";

const MAX_WINDOW_MS = 10 * 60_000;

type Row = { service: string; instance: string; traceId: string; spanId: string; name: string; ts: number; durationMs: number; error: number };

/** Transactions (Server spans) of one service (optionally an instance group: repeated ?instance=), or of all services when `service` is omitted, newest first. Reads the request, so it always runs at request time. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const service = sp.get("service");
  const { instances } = parseScope(sp); // trimmed, deduped, capped at MAX_INSTANCES
  const until = Math.round(sp.has("until") ? Number(sp.get("until")) : Date.now());
  const since = Math.round(Number(sp.get("since") ?? NaN));
  // Safe integers only: String(1e21) is "1e+21", which ClickHouse rejects as an Int64.
  if (service === "" || (instances.length > 0 && !service) || !Number.isSafeInteger(since) || !Number.isSafeInteger(until) || since > until) {
    return Response.json({ error: "since (epoch ms) is required; service, instance (repeatable, needs service) and until are optional" }, { status: 400 });
  }

  const scope = scopeWhere({ service: service ?? undefined, instances });
  const rows = await query<Row>(
    `SELECT ServiceName AS service, ${INSTANCE_COL} AS instance, TraceId AS traceId, SpanId AS spanId, SpanName AS name,
            toUnixTimestamp64Milli(Timestamp) AS ts, Duration / 1e6 AS durationMs, StatusCode = 'Error' AS error
     FROM otel_traces
     WHERE SpanKind = 'Server'${scope.sql}
       AND Timestamp >= fromUnixTimestamp64Milli({since:Int64})
       AND Timestamp < fromUnixTimestamp64Milli({until:Int64})
     ORDER BY Timestamp DESC
     LIMIT {limit:UInt32}`,
    // shortcut: a 5-minute first load is capped (~17 TPS per service, ~67 TPS overall); older points stay empty above that, page backwards if traffic gets that busy.
    { ...scope.params, limit: service ? 5000 : 20000, since: Math.max(since, until - MAX_WINDOW_MS), until },
  );
  return Response.json(
    rows.map((r) => ({ ...r, error: r.error === 1 })),
    { headers: { "Cache-Control": "no-store" } },
  );
}
