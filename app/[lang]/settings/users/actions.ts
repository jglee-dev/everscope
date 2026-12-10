"use server";
// User management. Next.js rejects cross-origin calls (Origin vs Host); every action checks the admin role itself,
// since actions are reachable by direct POST.
import { redirect } from "next/navigation";
import { requireAdmin } from "@/lib/auth/current-user";
import { hashPassword } from "@/lib/auth/password";
import { changeError, newUserError, parseRole, passwordError, type Role, type UserError } from "@/lib/auth/roles";
import { findUser, listUsers, normalizeUsername, saveUser, whenReady } from "@/lib/auth/users";
import { defaultLocale, hasLocale } from "@/i18n/config";

/** op = add (username, password, role) | password (username, password) | role (username, role) | disabled (username, disabled=1|0). */
export async function manageUser(form: FormData): Promise<void> {
  const me = await requireAdmin();
  const raw = String(form.get("locale") ?? "");
  const page = `/${hasLocale(raw) ? raw : defaultLocale}/settings/users`;
  const username = normalizeUsername(String(form.get("username") ?? ""));
  const password = String(form.get("password") ?? "");
  function fail(error: UserError): never {
    redirect(`${page}?${new URLSearchParams({ error, for: username.slice(0, 64) })}`);
  }

  await whenReady();
  const op = form.get("op");
  if (op === "add") {
    const role = parseRole(form.get("role"));
    const err = newUserError(username, password, role);
    if (err) fail(err);
    if (await findUser(username)) fail("exists");
    await saveUser(username, await hashPassword(password), false, role as Role); // newUserError checked it
  } else {
    const user = await findUser(username);
    if (!user) fail("notFound");
    const { password_hash, disabled, role } = user;
    if (op === "password") {
      const err = passwordError(password);
      if (err) fail(err);
      // Keeps the disabled state: enabling is its own button.
      await saveUser(username, await hashPassword(password), !!disabled, role);
    } else if (op === "role" || op === "disabled") {
      const nextRole = op === "role" ? parseRole(form.get("role")) : role;
      if (!nextRole) fail("role");
      const next = { role: nextRole, disabled: op === "disabled" ? form.get("disabled") === "1" : !!disabled };
      // Checked against the rows as they are now, not as the page showed them.
      const err = changeError(await listUsers(), me.username, username, next);
      if (err) fail(err);
      await saveUser(username, password_hash, next.disabled, next.role);
    } else {
      throw new Error("Unknown operation");
    }
  }
  redirect(`${page}?${new URLSearchParams({ saved: username.slice(0, 64) })}`);
}
