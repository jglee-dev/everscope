/** Rows of (key, time, value) -> one value array per key over the sorted union of times. Missing points are NaN (gaps). */
export function pivot(rows: { k: string; t: number; v: number }[]) {
  const times = [...new Set(rows.map((r) => r.t))].sort((a, b) => a - b);
  const at = new Map(times.map((t, i) => [t, i]));
  const lines = new Map<string, number[]>();
  for (const r of rows) {
    let vs = lines.get(r.k);
    if (!vs) lines.set(r.k, (vs = Array<number>(times.length).fill(NaN)));
    vs[at.get(r.t)!] = r.v;
  }
  return { times, lines };
}

/** Last finite value, or undefined. */
export const lastFinite = (vs: number[]) => vs.findLast(Number.isFinite);
