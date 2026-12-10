import { cache } from "react";
import { cookies } from "next/headers";
import { io } from "next/cache";
import { parseRole, type Role } from "./roles.ts";
import { authSecret, SESSION_COOKIE, verifySession } from "./session.ts";
import { findUser, whenReady } from "./users.ts";

/** The username in a valid session cookie, or null. Reads cookies(): runtime data, so call it inside a <Suspense> boundary. */
export async function currentUser(): Promise<string | null> {
  const secret = authSecret();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // verifySession reads the clock: io() keeps that out of every prerender, including the runtime one that
  // connection() lets through (Next flagged Date.now() as blocking-prerender-current-time).
  await io();
  return secret && token ? ((await verifySession(token, secret))?.u ?? null) : null;
}

export type Account = { username: string; role: Role };

/**
 * The signed-in user as stored now: null when the session is missing or the user was disabled or removed since sign-in.
 * One ClickHouse lookup per request (React cache); throws when ClickHouse is down. Use this, not currentUser(), for access decisions.
 */
export const currentAccount = cache(async (): Promise<Account | null> => {
  const username = await currentUser();
  if (!username) return null;
  await whenReady(); // older installs get the role column before the first lookup
  const user = await findUser(username);
  // A role written by hand outside admin/viewer gets the lesser one.
  return user && !user.disabled ? { username: user.username, role: parseRole(user.role) ?? "viewer" } : null;
});

/** For Server Actions that change settings: they are reachable by direct POST, so each one checks for itself. */
export async function requireAdmin(): Promise<Account> {
  const account = await currentAccount();
  if (account?.role !== "admin") throw new Error("Forbidden");
  return account;
}
