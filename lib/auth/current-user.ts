import { cookies } from "next/headers";
import { io } from "next/cache";
import { authSecret, SESSION_COOKIE, verifySession } from "./session.ts";

/** The signed-in username, or null. Reads cookies(): runtime data, so call it inside a <Suspense> boundary. */
export async function currentUser(): Promise<string | null> {
  const secret = authSecret();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // verifySession reads the clock: io() keeps that out of every prerender, including the runtime one that
  // connection() lets through (Next flagged Date.now() as blocking-prerender-current-time).
  await io();
  return secret && token ? ((await verifySession(token, secret))?.u ?? null) : null;
}
