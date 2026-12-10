// The time window every range-based page reads: a relative ?range= or an absolute ?from=&to= (unix seconds, UTC).
// URL parsing, the SQL bounds and the chart-zoom mapping. No next/* or "@/" imports so node:test can load it.

export type TimeWindow = {
  from: number; // unix s
  to: number; // unix s (relative: now)
  seconds: number; // to - from
  absolute: boolean; // from/to came from the URL
  ignored: boolean; // from/to were given but not usable on this page, so it shows its relative range
  now: number; // unix s when parsed (raw-retention and rollup decisions)
};

/** What a page can show: its longest span and how far back its data goes (seconds before now). */
export type WindowLimits = { max: number; oldest: number };

/** Shortest absolute window. */
export const MIN_WINDOW = 60;
// Producer and browser clocks drift: a window may end a little after the server's now.
const FUTURE_SLACK = 60;

const unix = (s?: string) => (s && /^\d{1,10}$/.test(s) ? Number(s) : undefined);

/**
 * from/to replace the relative range when both are valid here: from + MIN_WINDOW <= to <= now + 60s,
 * span <= limits.max, and from no older than limits.oldest. Otherwise the relative range ending now, with `ignored` set.
 */
export function parseWindow(fromRaw: string | undefined, toRaw: string | undefined, seconds: number, limits: WindowLimits, now: number): TimeWindow {
  const from = unix(fromRaw);
  const to = unix(toRaw);
  if (from !== undefined && to !== undefined && to - from >= MIN_WINDOW && to - from <= limits.max && to <= now + FUTURE_SLACK && from >= now - limits.oldest)
    return { from, to, seconds: to - from, absolute: true, ignored: false, now };
  return { from: now - seconds, to: now, seconds, absolute: false, ignored: Boolean(fromRaw || toRaw), now };
}

/** Write an absolute window into a query string (relative windows add nothing: range says it). */
export function setWindow(q: URLSearchParams, w?: TimeWindow): URLSearchParams {
  if (w?.absolute) {
    q.set("from", String(w.from));
    q.set("to", String(w.to));
  }
  return q;
}

/** The current query with from/to set (or dropped when omitted); a paging cursor belongs to the old result set. */
export function withWindow(search: string, win?: { from: number; to: number }): string {
  const q = new URLSearchParams(search);
  q.delete("before");
  q.delete("from");
  q.delete("to");
  if (win) {
    q.set("from", String(win.from));
    q.set("to", String(win.to));
  }
  return q.toString();
}

/** The part of the window no older than `oldest` seconds (raw-only queries on rollup pages); seconds 0 = nothing left. */
export function clipWindow(w: TimeWindow, oldest: number): TimeWindow {
  const from = Math.min(w.to, Math.max(w.from, w.now - oldest));
  return { ...w, from, seconds: w.to - from };
}

// SQL bounds as UInt32 unix-second expressions. Relative windows end at ClickHouse's now() (as before: no app/DB
// clock skew, no upper bound so spans from clocks running ahead still show); absolute ones end at {to}.
// Params: windowParams(w) (seconds, plus to when absolute); `aligned` and fillSql also need {step:UInt32}.
export const endSql = (w: TimeWindow) => (w.absolute ? "{to:UInt32}" : "toUnixTimestamp(now())");
export const startSql = (w: TimeWindow) => `(${endSql(w)} - {seconds:UInt32})`;
/** startSql in unix s, given ClickHouse's now() (`dbNow`) for relative windows. */
export const windowStart = (w: TimeWindow, dbNow: number) => (w.absolute ? w.from : dbNow - w.seconds);
export const windowParams = (w: TimeWindow): { seconds: number; to?: number } =>
  w.absolute ? { seconds: w.seconds, to: w.to } : { seconds: w.seconds };

/** `col` (DateTime or DateTime64) inside the window; `aligned` starts on a {step} boundary so the first chart bucket is complete. */
export function windowWhere(w: TimeWindow, col: string, aligned = false): string {
  const start = aligned ? `intDiv(${startSql(w)}, {step:UInt32}) * {step:UInt32}` : startSql(w);
  return `${col} >= toDateTime(${start})${w.absolute ? ` AND ${col} < toDateTime({to:UInt32})` : ""}`;
}

/** ORDER BY t WITH FILL over the window's buckets (t = intDiv(ts, step) * step). */
export const fillSql = (w: TimeWindow) =>
  `WITH FILL FROM intDiv(${startSql(w)}, {step:UInt32}) * {step:UInt32} TO ${endSql(w)} STEP {step:UInt32}`;

const NICE_STEPS = [1, 2, 5, 10, 15, 20, 30, 60];

/** Chart bucket: the relative range's own step, or ~60 buckets over an absolute span (whole minutes past 1 min; `min` 60 for the rollup). */
export function windowStep(w: TimeWindow, relStep: number, min = 1): number {
  if (!w.absolute) return relStep;
  const s = Math.ceil(w.seconds / 60);
  return Math.max(min, s <= 60 ? NICE_STEPS.find((n) => n >= s)! : Math.ceil(s / 60) * 60);
}

/**
 * Drag-to-zoom: pixels a..b over a plot `width` px wide whose left/right edges are t0/t1 (unix s) -> a window,
 * or null for a click or a drag under 1% of the width. Widened to MIN_WINDOW so the page accepts it.
 */
export function zoomWindow(a: number, b: number, width: number, t0: number, t1: number): { from: number; to: number } | null {
  const clamp = (x: number) => Math.min(width, Math.max(0, x));
  const lo = clamp(Math.min(a, b));
  const hi = clamp(Math.max(a, b));
  if (!(width > 0) || t1 <= t0 || hi - lo < width * 0.01) return null;
  const at = (x: number) => t0 + (x / width) * (t1 - t0);
  const from = Math.floor(at(lo));
  return { from, to: Math.max(Math.ceil(at(hi)), from + MIN_WINDOW) };
}
