import { existsSync } from "node:fs";
import { defineConfig, devices } from "@playwright/test";
import { AUTH } from "./e2e/auth-paths.ts";

// ClickHouse settings for global setup (lib/clickhouse.ts reads process.env at import); workers inherit them.
if (existsSync(".env")) process.loadEnvFile(".env");

const baseURL = process.env.E2E_BASE_URL ?? "http://localhost:3000";

// Locally: runs against an already-running server (pnpm dev). CI: serves the build made before (pnpm build).
export default defineConfig({
  testDir: "e2e",
  globalSetup: "./e2e/global-setup.ts",
  forbidOnly: !!process.env.CI,
  reporter: process.env.CI ? [["list"], ["html", { open: "never" }]] : "list",
  timeout: 60_000,
  use: {
    ...devices["Desktop Chrome"],
    baseURL,
    viewport: { width: 1440, height: 900 },
    storageState: AUTH.admin,
    trace: "retain-on-failure",
  },
  // 1280x800: the smallest PC screen the `fit` layouts (>= 1280x760) must fit, where pages overflow first.
  projects: [{ name: "chromium" }, { name: "chromium-1280", use: { viewport: { width: 1280, height: 800 } } }],
  webServer: process.env.CI ? { command: "pnpm start", url: `${baseURL}/ko/login`, reuseExistingServer: false, timeout: 120_000 } : undefined,
});
