// Server-only ClickHouse access over its HTTP interface (no client library needed).
const URL_BASE = process.env.CLICKHOUSE_URL ?? "http://localhost:8123";
const USER = process.env.CLICKHOUSE_USER ?? "otel";
const PASSWORD = process.env.CLICKHOUSE_PASSWORD ?? "otel";
const DATABASE = process.env.CLICKHOUSE_DB ?? "otel";

export type Param = string | number | string[];

/** Array(String) params travel as a ClickHouse array literal; quote and escape each element. */
export function encodeParam(v: Param): string {
  if (!Array.isArray(v)) return String(v);
  return `[${v.map((s) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`).join(",")}]`;
}

/**
 * Run a SELECT and return rows. Pass user input only through `params`,
 * referenced in SQL as {name:Type} — ClickHouse binds them server-side.
 */
export async function query<T>(sql: string, params: Record<string, Param> = {}): Promise<T[]> {
  const qs = new URLSearchParams({
    database: DATABASE,
    default_format: "JSON",
    output_format_json_quote_64bit_integers: "0",
  });
  for (const [k, v] of Object.entries(params)) qs.set(`param_${k}`, encodeParam(v));

  const res = await fetch(`${URL_BASE}/?${qs}`, {
    method: "POST",
    body: sql,
    headers: { "X-ClickHouse-User": USER, "X-ClickHouse-Key": PASSWORD },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${(await res.text()).slice(0, 500)}`);
  return ((await res.json()) as { data: T[] }).data;
}
