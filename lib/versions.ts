// Deploy comparison: each service.version is compared with the version deployed before it.
// No next/* or "@/" imports so node:test can load it.

export type VersionStats = {
  version: string;
  n: number;
  errors: number;
  avg: number; // ms
  p95: number; // ms
  first: number; // unix s, first span in the range
  last: number;
  instances: string[];
};

export type VersionCompared = VersionStats & {
  errPct: number;
  base: VersionStats | null; // the previous version, null for the oldest
  dErrPp: number | null; // error rate change, percentage points
  dP95: number | null; // p95 change, ratio (0.2 = +20%)
  regressed: boolean;
};

// A regression needs a real change, not noise: +1pp errors, or p95 +20% and at least +20ms.
export const REGRESSION = { errPp: 1, p95Ratio: 0.2, p95Ms: 20 };
// Versions first seen this close together (a rolling or canary deploy) are ordered by version string instead.
const SAME_DEPLOY_SEC = 60;

/** Newest version first, each compared with the next older one. */
export function compareVersions(rows: VersionStats[]): VersionCompared[] {
  const sorted = [...rows].sort(
    (a, b) =>
      (Math.abs(a.first - b.first) < SAME_DEPLOY_SEC ? 0 : a.first - b.first) ||
      a.version.localeCompare(b.version, undefined, { numeric: true }),
  );
  const errPct = (r: VersionStats) => (r.n ? (r.errors * 100) / r.n : 0);
  return sorted
    .map((r, i) => {
      const base = sorted[i - 1] ?? null;
      const dErrPp = base ? errPct(r) - errPct(base) : null;
      const dP95 = base && base.p95 > 0 ? r.p95 / base.p95 - 1 : null;
      const regressed =
        (dErrPp !== null && dErrPp >= REGRESSION.errPp) ||
        (dP95 !== null && base !== null && dP95 >= REGRESSION.p95Ratio && r.p95 - base.p95 >= REGRESSION.p95Ms);
      return { ...r, errPct: errPct(r), base, dErrPp, dP95, regressed };
    })
    .reverse();
}
