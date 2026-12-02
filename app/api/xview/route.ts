import type { NextRequest } from "next/server";
import { query } from "@/lib/clickhouse";

const MAX_WINDOW_MS = 10 * 60_000;

type Row = { traceId: string; spanId: string; name: string; ts: number; durationMs: number; error: number };

/** Transactions (Server spans) of one service, newest first. Reads the request, so it always runs at request time. */
export async function GET(req: NextRequest) {
  const sp = req.nextUrl.searchParams;
  const service = sp.get("service");
  const until = Math.round(sp.has("until") ? Number(sp.get("until")) : Date.now());
  const since = Math.round(Number(sp.get("since") ?? NaN));
  // Safe integers only: String(1e21) is "1e+21", which ClickHouse rejects as an Int64.
  if (!service || !Number.isSafeInteger(since) || !Number.isSafeInteger(until) || since > until) {
    return Response.json({ error: "service, since (epoch ms) and optional until are required" }, { status: 400 });
  }

  const rows = await query<Row>(
    `SELECT TraceId AS traceId, SpanId AS spanId, SpanName AS name,
            toUnixTimestamp64Milli(Timestamp) AS ts, Duration / 1e6 AS durationMs, StatusCode = 'Error' AS error
     FROM otel_traces
     WHERE ServiceName = {service:String} AND SpanKind = 'Server'
       AND Timestamp >= fromUnixTimestamp64Milli({since:Int64})
       AND Timestamp < fromUnixTimestamp64Milli({until:Int64})
     ORDER BY Timestamp DESC
     LIMIT 5000`,
    // shortcut: above ~17 TPS a 5-minute first load hits this cap and the older part stays empty; page backwards if services get that busy.
    { service, since: Math.max(since, until - MAX_WINDOW_MS), until },
  );
  return Response.json(
    rows.map((r) => ({ ...r, error: r.error === 1 })),
    { headers: { "Cache-Control": "no-store" } },
  );
}
