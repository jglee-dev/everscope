// `pnpm db:migrate`: create everscope's own ClickHouse tables (span rollups) and backfill them once. Safe to rerun.
import { ensureRollups } from "../lib/rollups.ts";

try {
  await ensureRollups((m) => console.log(m));
  console.log("OK: rollups ready");
} catch (err) {
  console.error(`FAILED: ${(err as Error).message}`);
  process.exitCode = 1;
}
