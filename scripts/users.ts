// `pnpm user:add <name>` / `pnpm user:passwd <name>` / `pnpm user:disable <name>`.
// The password is read from a hidden prompt, or from the first line of stdin when it is not a TTY (never argv).
import { hashPassword, MIN_PASSWORD_LENGTH } from "../lib/auth/password.ts";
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

const [cmd, rawName] = process.argv.slice(2);
const username = normalizeUsername(rawName ?? "");
if (!["add", "passwd", "disable"].includes(cmd) || !USERNAME_RE.test(username)) {
  fail("Usage: pnpm user:add|user:passwd|user:disable <username>  (3-64 chars: a-z 0-9 . _ -)");
}

await ensureTable();
const existing = await findUser(username);
if (cmd === "add" && existing) fail(`User "${username}" already exists. Use pnpm user:passwd to change the password.`);
if (cmd !== "add" && !existing) fail(`User "${username}" does not exist.`);

if (cmd === "disable") {
  await saveUser(username, existing!.password_hash, true);
  console.log(`Disabled "${username}". Sessions already issued stay valid until they expire (up to 12h).`);
} else {
  const password = await readPassword();
  if (password.length < MIN_PASSWORD_LENGTH) fail(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  // passwd re-enables a disabled user: setting a new password is the way back in.
  await saveUser(username, await hashPassword(password));
  console.log(cmd === "add" ? `Created "${username}".` : `Changed the password of "${username}".`);
}
