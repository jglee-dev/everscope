// Two throwaway users (admin, viewer) signed in through the real login page; the returned teardown deletes exactly them.
import { randomBytes } from "node:crypto";
import { chromium, type FullConfig } from "@playwright/test";
import { exec } from "../lib/clickhouse.ts";
import { hashPassword } from "../lib/auth/password.ts";
import { ensureTable, saveUser } from "../lib/auth/users.ts";
import { AUTH } from "./auth-paths.ts";

const deleteUsers = (names: string[]) =>
  exec("ALTER TABLE everscope_users DELETE WHERE username IN {names:Array(String)} SETTINGS mutations_sync = 1", { names });

export default async function globalSetup(config: FullConfig) {
  const { baseURL } = config.projects[0].use;
  const tag = randomBytes(4).toString("hex");
  const users = (["admin", "viewer"] as const).map((role) => ({ role, username: `e2e-${role}-${tag}`, password: randomBytes(18).toString("base64url") }));
  const names = users.map((u) => u.username);

  await ensureTable();
  const browser = await chromium.launch();
  try {
    for (const u of users) {
      await saveUser(u.username, await hashPassword(u.password), false, u.role);
      const page = await browser.newPage({ baseURL });
      await page.goto("/ko/login");
      await page.locator("#username").fill(u.username);
      await page.locator("#password").fill(u.password);
      await page.locator('button[type="submit"]').click();
      await page.waitForURL((url) => !url.pathname.endsWith("/login"));
      await page.context().storageState({ path: AUTH[u.role] });
      await page.close();
    }
  } catch (err) {
    await deleteUsers(names);
    throw err;
  } finally {
    await browser.close();
  }
  return () => deleteUsers(names);
}
