// Users live in ClickHouse (ReplacingMergeTree: every change inserts a row with a higher version; FINAL reads the latest).
import { exec, query } from "../clickhouse.ts";
import { dummyHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "./password.ts";
import type { Role } from "./roles.ts";
import { USERNAME_RE } from "./session.ts";

export type User = { username: string; password_hash: string; disabled: number; role: Role };

export const normalizeUsername = (raw: string) => raw.trim().toLowerCase();

export async function ensureTable(): Promise<void> {
  await exec(`CREATE TABLE IF NOT EXISTS everscope_users (
    username String,
    password_hash String,
    disabled UInt8 DEFAULT 0,
    created_at DateTime64(3) DEFAULT now64(3),
    version UInt64
  ) ENGINE = ReplacingMergeTree(version) ORDER BY username`);
  // Added later: rows written before it read as 'admin', since every user had full access then.
  await exec(`ALTER TABLE everscope_users ADD COLUMN IF NOT EXISTS role LowCardinality(String) DEFAULT 'admin' AFTER disabled`);
}

export async function findUser(username: string, timeoutMs?: number): Promise<User | null> {
  const rows = await query<User>(
    "SELECT username, password_hash, disabled, role FROM everscope_users FINAL WHERE username = {u:String} LIMIT 1",
    { u: username },
    { timeoutMs },
  );
  return rows[0] ?? null;
}

// On globalThis: proxy.ts and the app are bundled separately, and saveUser (app side) must clear what proxy cached.
const g = globalThis as { __everscopeEnabled?: Map<string, { ok: Promise<boolean>; until: number }> };
const enabled = (g.__everscopeEnabled ??= new Map());

/**
 * For proxy.ts: does this user still exist and is it enabled? So a disabled user is signed out on the next request,
 * not when the 12h cookie expires. Fails open when ClickHouse is unreachable or slow (2s): pages fail then anyway, and actions check again.
 * The promise is cached, so concurrent requests share one lookup and an outage costs one timeout per 15s, not one per request.
 * shortcut: cached 15s per process (saveUser clears its own process's entry), so a disable from the CLI or another replica
 * takes up to 15s to bite; use a shared session store if that is too slow.
 */
export function stillEnabled(username: string): Promise<boolean> {
  const now = Date.now();
  const hit = enabled.get(username);
  if (hit && hit.until > now) return hit.ok;
  if (enabled.size > 10_000) enabled.clear();
  const ok = findUser(username, 2_000).then((u) => !!u && !u.disabled, () => true);
  enabled.set(username, { ok, until: now + 15_000 });
  return ok;
}

export type UserRow = { username: string; role: Role; disabled: number; created: number; changed: number };

/** Every user, without password hashes; `changed` is the version (epoch ms of the last write, see saveUser). */
export const listUsers = () =>
  query<UserRow>(
    `SELECT username, role, disabled, toUnixTimestamp64Milli(created_at) AS created, version AS changed
     FROM everscope_users FINAL ORDER BY username`,
  );

/**
 * Insert a new version of the user (create, password, role or disabled change); created_at is kept from the first row.
 * Callers pass the fields they keep from findUser().
 * shortcut: read-modify-write, so two admins changing the same user at the same instant can lose one change; fine for a handful of admins.
 */
export async function saveUser(username: string, passwordHash: string, disabled: boolean, role: Role): Promise<void> {
  await exec(
    `INSERT INTO everscope_users (username, password_hash, disabled, role, created_at, version)
     SELECT {u:String}, {h:String}, {d:UInt8}, {r:String},
            ifNull((SELECT min(created_at) FROM everscope_users WHERE username = {u:String} HAVING count() > 0), now64(3)),
            greatest(toUInt64(toUnixTimestamp64Milli(now64(3))),
                     (SELECT max(version) FROM everscope_users WHERE username = {u:String}) + 1)`,
    // version is computed by ClickHouse and always above the previous row, so a client with a slow clock cannot lose its write.
    { u: username, h: passwordHash, d: disabled ? 1 : 0, r: role },
  );
  enabled.delete(username);
}

/**
 * Create the table, and with an empty table plus ADMIN_USERNAME/ADMIN_PASSWORD, the first admin.
 * Two processes racing here both insert the same username with a hash of the same password; FINAL keeps one, either works.
 */
async function bootstrap(): Promise<void> {
  await Promise.all([ensureTable(), dummyHash()]); // warm the dummy hash so an unknown username never costs two scrypts

  const username = normalizeUsername(process.env.ADMIN_USERNAME ?? "");
  const password = process.env.ADMIN_PASSWORD ?? "";
  if (!username || !password) return;
  if (!USERNAME_RE.test(username) || password.length < MIN_PASSWORD_LENGTH) {
    console.error(`[auth] ADMIN_USERNAME/ADMIN_PASSWORD ignored: username must match ${USERNAME_RE}, password needs ${MIN_PASSWORD_LENGTH}+ characters.`);
    return;
  }
  const [{ n }] = await query<{ n: number }>("SELECT count() AS n FROM everscope_users FINAL");
  if (n > 0) return;
  await saveUser(username, await hashPassword(password), false, "admin");
  console.log(`[auth] created the first user "${username}" from ADMIN_USERNAME`);
}

let ready: Promise<void> | undefined;
/** Table (and role column) in place, first admin created; once per process, retried after a failure. */
export const whenReady = () =>
  (ready ??= bootstrap().catch((err) => {
    ready = undefined; // retry on the next attempt (ClickHouse may come up later)
    throw err;
  }));

/** The username when the password matches an enabled user, else null. Always runs one scrypt. */
export async function authenticate(rawUsername: string, password: string): Promise<string | null> {
  await whenReady();
  const username = normalizeUsername(rawUsername);
  const user = USERNAME_RE.test(username) ? await findUser(username) : null;
  const ok = await verifyPassword(password, user?.password_hash ?? (await dummyHash()));
  return ok && user && !user.disabled ? user.username : null;
}
