"use server";
// Server Actions: Next.js rejects cross-origin calls (Origin vs Host), which covers CSRF for login and logout.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { defaultLocale, hasLocale } from "@/i18n/config";
import { safeNext, withLocale } from "./guard.ts";
import { clientIp, loginLimits } from "./rate-limit.ts";
import { authSecret, SESSION_COOKIE, SESSION_TTL_SEC, signSession } from "./session.ts";
import { authenticate, normalizeUsername } from "./users.ts";

export type LoginState = { error: "invalid" | "locked" | "unavailable"; username: string } | undefined;

export async function login(_prev: LoginState, form: FormData): Promise<LoginState> {
  const raw = String(form.get("locale") ?? "");
  const locale = hasLocale(raw) ? raw : defaultLocale;
  const username = normalizeUsername(String(form.get("username") ?? ""));
  const password = String(form.get("password") ?? "");
  const h = await headers();
  const ip = clientIp(h.get("x-forwarded-for"));

  if (loginLimits.blocked(ip, username)) return { error: "locked", username };
  const secret = authSecret();
  if (!secret) return { error: "unavailable", username };

  loginLimits.reserve(ip, username); // counted before the slow scrypt, so concurrent guesses cannot exceed the limit
  let user: string | null;
  try {
    user = await authenticate(username, password);
  } catch (err) {
    loginLimits.release(ip, username); // an outage is not a guess
    console.error("[auth] login failed:", (err as Error).message);
    return { error: "unavailable", username };
  }
  if (!user) return { error: loginLimits.blocked(ip, username) ? "locked" : "invalid", username };
  loginLimits.succeed(ip, username);

  (await cookies()).set(SESSION_COOKIE, await signSession(user, secret), {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    secure: h.get("x-forwarded-proto") === "https" || process.env.NODE_ENV === "production",
    maxAge: SESSION_TTL_SEC,
  });
  const next = safeNext(form.get("next"));
  redirect(next ? withLocale(next, locale) : `/${locale}`);
}

export async function logout(locale: string): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE);
  redirect(`/${hasLocale(locale) ? locale : defaultLocale}/login`);
}
