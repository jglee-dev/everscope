import type { NextRequest } from "next/server";
import { query } from "@/lib/clickhouse";
import { buildWhere, parseFilters } from "@/lib/logs";
import { logColumns, type LogRecord } from "@/app/[lang]/logs/log-row";
import { MAX_ROWS } from "@/app/[lang]/logs/merge";
import { nowSeconds } from "@/lib/clock";

/**
 * Live tail feed: logs matching the log explorer's filters (same query params) at or after `since` (epoch ms), newest first.
 * `since` is inclusive, so callers re-ask an overlap and dedupe by `id`; equal timestamps are never lost.
 */
export async function GET(req: NextRequest) {
  const sp = new URLSearchParams(req.nextUrl.searchParams);
  // Live tail follows now: an absolute window does not apply here.
  sp.delete("from");
  sp.delete("to");
  const filters = { ...parseFilters(sp, await nowSeconds()), before: undefined };
  const rawSince = sp.get("since");
  const since = rawSince === null ? undefined : Number(rawSince);
  // parseFilters drops bad values silently (fine for a URL bar); an API caller should hear about them.
  const bad =
    (since !== undefined && (!/^\d{1,15}$/.test(rawSince!) || !Number.isSafeInteger(since))) ||
    (["level", "traceId", "range", "service"] as const).some((k) => {
      const raw = sp.get(k)?.trim().toLowerCase();
      return raw && String(filters[k]).toLowerCase() !== raw;
    }) ||
    sp.getAll("instance").some((i) => i.trim() && !filters.instances.includes(i.trim()));
  if (bad) return Response.json({ error: "invalid filter or since (epoch ms)" }, { status: 400 });

  const { where, params } = buildWhere(filters);
  const rows = await query<LogRecord>(
    `SELECT ${logColumns} FROM otel_logs
     WHERE ${where}${since === undefined ? "" : " AND Timestamp >= fromUnixTimestamp64Milli({since:Int64})"}
     ORDER BY Timestamp DESC LIMIT {limit:UInt32}`,
    { ...params, ...(since === undefined ? {} : { since }), limit: MAX_ROWS },
  );
  return Response.json(rows, { headers: { "Cache-Control": "no-store" } });
}
