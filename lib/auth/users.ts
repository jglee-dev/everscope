// Users live in ClickHouse (ReplacingMergeTree: every change inserts a row with a higher version; FINAL reads the latest).
import { exec, query } from "../clickhouse.ts";
import { dummyHash, hashPassword, MIN_PASSWORD_LENGTH, verifyPassword } from "./password.ts";
import { USERNAME_RE } from "./session.ts";

export type User = { username: string; password_hash: string; disabled: number };

export const normalizeUsername = (raw: string) => raw.trim().toLowerCase();

export const ensureTable = () =>
  exec(`CREATE TABLE IF NOT EXISTS everscope_users (
    username String,
    password_hash String,
    disabled UInt8 DEFAULT 0,
    created_at DateTime64(3) DEFAULT now64(3),
    version UInt64
  ) ENGINE = ReplacingMergeTree(version) ORDER BY username`);

export async function findUser(username: string): Promise<User | null> {
  const rows = await query<User>(
    "SELECT username, password_hash, disabled FROM everscope_users FINAL WHERE username = {u:String} LIMIT 1",
    { u: username },
  );
  return rows[0] ?? null;
}

/** Insert a new version of the user (create, password change or disable); created_at is kept from the first row. */
export async function saveUser(username: string, passwordHash: string, disabled = false): Promise<void> {
  await exec(
    `INSERT INTO everscope_users (username, password_hash, disabled, created_at, version)
     SELECT {u:String}, {h:String}, {d:UInt8},
            ifNull((SELECT min(created_at) FROM everscope_users WHERE username = {u:String} HAVING count() > 0), now64(3)),
            greatest(toUInt64(toUnixTimestamp64Milli(now64(3))),
                     (SELECT max(version) FROM everscope_users WHERE username = {u:String}) + 1)`,
    // version is computed by ClickHouse and always above the previous row, so a client with a slow clock cannot lose its write.
    { u: username, h: passwordHash, d: disabled ? 1 : 0 },
  );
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
  await saveUser(username, await hashPassword(password));
  console.log(`[auth] created the first user "${username}" from ADMIN_USERNAME`);
}

let ready: Promise<void> | undefined;
const whenReady = () =>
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
