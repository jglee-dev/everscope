// `pnpm db:migrate`: create everscope's own ClickHouse tables (span rollups, alert history and rules, users) and backfill rollups once. Safe to rerun.
import { ensureRollups } from "../lib/rollups.ts";
import { ensureAlertTables } from "../lib/alert-rules.ts";
import { ensureTable as ensureUsersTable } from "../lib/auth/users.ts";

try {
  await ensureRollups((m) => console.log(m));
  console.log("OK: rollups ready");
  await ensureAlertTables();
  console.log("OK: alert tables ready");
  await ensureUsersTable();
  console.log("OK: users table ready");
} catch (err) {
  console.error(`FAILED: ${(err as Error).message}`);
  process.exitCode = 1;
}
