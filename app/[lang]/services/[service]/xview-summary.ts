// Stats shown at the top of the X-View selection sheet.
export type Summary = { t0: number; t1: number; dMin: number; dMax: number; errors: number; avg: number; p95: number };

/** null for an empty selection. p95 is nearest-rank. */
export function summarize(points: readonly { ts: number; durationMs: number; error: boolean }[]): Summary | null {
  if (!points.length) return null;
  const d = points.map((p) => p.durationMs).sort((a, b) => a - b);
  const ts = points.map((p) => p.ts);
  return {
    t0: Math.min(...ts),
    t1: Math.max(...ts),
    dMin: d[0],
    dMax: d[d.length - 1],
    errors: points.filter((p) => p.error).length,
    avg: d.reduce((a, b) => a + b, 0) / d.length,
    p95: d[Math.ceil(d.length * 0.95) - 1],
  };
}
