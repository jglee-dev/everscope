import { cookies } from "next/headers";
import { connection } from "next/server";
import { authSecret, SESSION_COOKIE, verifySession } from "./session.ts";

/** The signed-in username, or null. Reads cookies(): runtime data, so call it inside a <Suspense> boundary. */
export async function currentUser(): Promise<string | null> {
  const secret = authSecret();
  const token = (await cookies()).get(SESSION_COOKIE)?.value;
  // verifySession reads the clock; without this, prerendering flags Date.now() (blocking-prerender-current-time).
  await connection();
  return secret && token ? ((await verifySession(token, secret))?.u ?? null) : null;
}
