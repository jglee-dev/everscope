import { test } from "node:test";
import assert from "node:assert/strict";
import { compareVersions, type VersionStats } from "./versions.ts";

const v = (version: string, first: number, o: Partial<VersionStats> = {}): VersionStats => ({
  version, n: 1000, errors: 0, avg: 50, p95: 100, first, last: first + 600, instances: [], ...o,
});

test("compareVersions: newest first, compared with the previous deploy", () => {
  const out = compareVersions([v("1.10.0", 2000, { errors: 30 }), v("1.9.0", 1000, { errors: 5 })]);
  assert.deepEqual(out.map((r) => r.version), ["1.10.0", "1.9.0"]);
  assert.equal(out[0].base?.version, "1.9.0");
  assert.equal(out[0].dErrPp, 2.5);
  assert.equal(out[0].regressed, true);
  assert.equal(out[1].base, null);
  assert.equal(out[1].regressed, false);
});

test("compareVersions: same-time deploys order by version, numerically", () => {
  const out = compareVersions([v("1.10.0", 1010), v("1.9.0", 1000 + 30)]);
  assert.deepEqual(out.map((r) => r.version), ["1.10.0", "1.9.0"]);
});

test("compareVersions: p95 regression needs both +20% and +20ms", () => {
  const [small] = compareVersions([v("a", 0, { p95: 10 }), v("b", 1000, { p95: 15 })]); // +50% but +5ms
  assert.equal(small.regressed, false);
  const [big] = compareVersions([v("a", 0, { p95: 100 }), v("b", 1000, { p95: 130 })]);
  assert.equal(big.regressed, true);
  assert.ok(Math.abs(big.dP95! - 0.3) < 1e-9);
});
