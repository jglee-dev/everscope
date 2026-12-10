// `pnpm user:add <name> [--role admin|viewer]` / `pnpm user:passwd <name>` / `pnpm user:disable <name>` / `pnpm user:role <name> admin|viewer`.
// The CLI is the recovery path, so it skips the web page's self and last-admin rules.
// The password is read from a hidden prompt, or from the first line of stdin when it is not a TTY (never argv).
import { hashPassword, MIN_PASSWORD_LENGTH } from "../lib/auth/password.ts";
import { parseRole, type Role } from "../lib/auth/roles.ts";
import { USERNAME_RE } from "../lib/auth/session.ts";
import { ensureTable, findUser, normalizeUsername, saveUser } from "../lib/auth/users.ts";

function fail(msg: string): never {
  console.error(msg);
  process.exit(1);
}

async function readStdinLine(): Promise<string> {
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data.split(/\r?\n/)[0];
}

/** Raw-mode prompt that echoes nothing. */
function promptHidden(label: string): Promise<string> {
  return new Promise((resolve) => {
    const { stdin, stderr } = process;
    stderr.write(label);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    let value = "";
    const onData = (chunk: string) => {
      for (const ch of chunk) {
        if (ch === "\r" || ch === "\n") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          stderr.write("\n");
          return resolve(value);
        }
        if (ch === "\u0003") {
          stdin.setRawMode(false);
          stderr.write("\n");
          process.exit(130);
        }
        if (ch === "\u007f" || ch === "\b") value = value.slice(0, -1);
        else value += ch;
      }
    };
    stdin.on("data", onData);
  });
}

async function readPassword(): Promise<string> {
  if (!process.stdin.isTTY) return readStdinLine();
  const first = await promptHidden("Password: ");
  if (first !== (await promptHidden("Repeat password: "))) fail("Passwords do not match.");
  return first;
}

const [cmd, rawName, ...rest] = process.argv.slice(2);
const username = normalizeUsername(rawName ?? "");
// add: `--role admin|viewer` (default viewer); role: the role as the next argument; passwd/disable: nothing more.
let role: Role | null = null;
let argsOk = rest.length === 0;
if (cmd === "role") {
  role = parseRole(rest[0]);
  argsOk = rest.length === 1 && !!role;
} else if (cmd === "add") {
  role = rest.length ? (rest[0] === "--role" ? parseRole(rest[1]) : null) : "viewer";
  argsOk = (rest.length === 0 || rest.length === 2) && !!role;
}
if (!["add", "passwd", "disable", "role"].includes(cmd) || !USERNAME_RE.test(username) || !argsOk) {
  fail("Usage: pnpm user:add <username> [--role admin|viewer] | user:passwd|user:disable <username> | user:role <username> admin|viewer  (username: 3-64 chars: a-z 0-9 . _ -)");
}

await ensureTable();
const existing = await findUser(username);
if (cmd === "add" && existing) fail(`User "${username}" already exists. Use pnpm user:passwd to change the password.`);
if (cmd !== "add" && !existing) fail(`User "${username}" does not exist.`);

if (cmd === "disable") {
  await saveUser(username, existing!.password_hash, true, existing!.role);
  console.log(`Disabled "${username}". Open sessions end on their next request.`);
} else if (cmd === "role") {
  await saveUser(username, existing!.password_hash, !!existing!.disabled, role!);
  console.log(`"${username}" is now ${role}.`);
} else {
  const password = await readPassword();
  if (password.length < MIN_PASSWORD_LENGTH) fail(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  // passwd re-enables a disabled user: setting a new password is the way back in.
  await saveUser(username, await hashPassword(password), false, existing?.role ?? role!);
  console.log(cmd === "add" ? `Created "${username}" (${role}).` : `Changed the password of "${username}".`);
}
