"use server";
// Self-service password change. Next.js rejects cross-origin calls (Origin vs Host); the user is checked here too.
import { redirect } from "next/navigation";
import { currentAccount } from "@/lib/auth/current-user";
import { hashPassword, verifyPassword } from "@/lib/auth/password";
import { passwordChangeLimits } from "@/lib/auth/rate-limit";
import { passwordError, type UserError } from "@/lib/auth/roles";
import { findUser, saveUser } from "@/lib/auth/users";
import { defaultLocale, hasLocale } from "@/i18n/config";

export async function changePassword(form: FormData): Promise<void> {
  const me = await currentAccount();
  if (!me) throw new Error("Unauthorized");
  const raw = String(form.get("locale") ?? "");
  const page = `/${hasLocale(raw) ? raw : defaultLocale}/account`;
  function fail(error: UserError): never {
    redirect(`${page}?${new URLSearchParams({ error })}`);
  }

  const next = String(form.get("next") ?? "");
  const err = passwordError(next, String(form.get("repeat") ?? ""));
  if (err) fail(err);
  const key = me.username;
  if (passwordChangeLimits.blocked(key)) fail("locked");
  passwordChangeLimits.fail(key); // counted before the slow scrypt, like login, so parallel guesses cannot slip past
  let user, ok;
  try {
    user = await findUser(me.username);
    ok = !!user && (await verifyPassword(String(form.get("current") ?? ""), user.password_hash));
  } catch (err) {
    passwordChangeLimits.undo(key); // ClickHouse down: not a wrong password
    throw err;
  }
  if (!user || !ok) fail("current");
  passwordChangeLimits.clear(key);
  await saveUser(user.username, await hashPassword(next), !!user.disabled, user.role);
  redirect(`${page}?saved=1`);
}
