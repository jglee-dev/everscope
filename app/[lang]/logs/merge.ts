// Live tail bookkeeping: polls re-ask an overlap window, so incoming rows repeat and may arrive out of order.

/** Polls ask from (newest seen - OVERLAP_MS): the collector batches logs, so late rows land a little in the past. */
export const OVERLAP_MS = 10_000;
export const MAX_ROWS = 500;

type Row = { id: string; ms: number };

/** Rows of `incoming` whose id is in none of `known` (each list newest first). */
export function fresh<T extends Row>(incoming: T[], ...known: T[][]): T[] {
  const ids = new Set(known.flat().map((r) => r.id));
  return incoming.filter((r) => !ids.has(r.id));
}

/** Union of both lists, newest first, deduped by id, capped at `max`. */
export function merge<T extends Row>(current: T[], incoming: T[], max = MAX_ROWS): T[] {
  return [...current, ...fresh(incoming, current)].sort((a, b) => b.ms - a.ms).slice(0, max);
}
