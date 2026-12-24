// `pnpm db:migrate`: create everscope's own ClickHouse tables (span rollups, alert history, rules and channels, SLOs, error status, users) and backfill rollups once. Safe to rerun.
import { ensureRollups } from "../lib/rollups.ts";
import { ensureAlertTables } from "../lib/alert-rules.ts";
import { ensureChannelTables } from "../lib/alert-channels.ts";
import { ensureTable as ensureUsersTable } from "../lib/auth/users.ts";
import { ensureSloTable } from "../lib/slo.ts";
import { ensureErrorStatusTable } from "../lib/error-status.ts";

try {
  await ensureRollups((m) => console.log(m));
  console.log("OK: rollups ready");
  await ensureAlertTables();
  console.log("OK: alert tables ready");
  await ensureChannelTables();
  console.log("OK: alert channel tables ready");
  await ensureSloTable();
  console.log("OK: SLO table ready");
  await ensureErrorStatusTable();
  console.log("OK: error status table ready");
  await ensureUsersTable();
  console.log("OK: users table ready");
} catch (err) {
  console.error(`FAILED: ${(err as Error).message}`);
  process.exitCode = 1;
}
