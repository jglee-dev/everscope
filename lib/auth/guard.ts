// Pure routing decisions for proxy.ts (no next/* imports, so node --test can load it).
import { locales, pickLocale } from "../../i18n/config.ts";

export type Decision =
  | { kind: "next" }
  | { kind: "redirect"; location: string }
  | { kind: "unauthorized" } // API without a session → 401 JSON
  | { kind: "unavailable" }; // AUTH_SECRET missing in production → 503

const isLoginPath = (path: string) => locales.some((l) => path === `/${l}/login`);
const loginUrl = (locale: string, next: string) => `/${locale}/login?next=${encodeURIComponent(next)}`;

/** A same-origin relative path to go to after login, or null. Rejects //host, /\host, absolute URLs and control characters. */
export function safeNext(raw: unknown): string | null {
  if (typeof raw !== "string" || !raw.startsWith("/") || raw.startsWith("//") || /[\\\x00-\x1f\x7f]/.test(raw)) return null;
  try {
    const u = new URL(raw, "http://same.invalid");
    const out = u.pathname + u.search + u.hash;
    // Check the normalized result too: dot segments collapse, so "/.//evil.com" becomes "//evil.com".
    if (u.origin !== "http://same.invalid" || isLoginPath(u.pathname) || out.startsWith("//") || out.includes("\\")) return null;
    return out;
  } catch {
    return null;
  }
}

/** Swap the locale prefix of a safe next path for `locale`, so switching language on the login page sticks. */
export const withLocale = (next: string, locale: string) =>
  next.replace(new RegExp(`^/(${locales.join("|")})(?=[/?#]|$)`), `/${locale}`);

/**
 * Locale redirect (/services/x → /{locale}/services/x) plus the auth guard.
 * Public: /{locale}/login and exactly /api/health (also without AUTH_SECRET). Everything else in the matcher, /api/* included, needs a session.
 */
export function decide(req: { pathname: string; search: string; acceptLanguage: string | null; authed: boolean; available: boolean }): Decision {
  const { pathname, search, authed, available } = req;
  if (pathname === "/api/health") return { kind: "next" };
  const api = pathname === "/api" || pathname.startsWith("/api/");
  const locale = locales.find((l) => pathname === `/${l}` || pathname.startsWith(`/${l}/`));

  if (!api && !locale) {
    const l = pickLocale(req.acceptLanguage);
    const target = `/${l}${pathname === "/" ? "" : pathname}${search}`;
    return { kind: "redirect", location: authed || !available || isLoginPath(`/${l}${pathname}`) ? target : loginUrl(l, target) };
  }
  if (locale && isLoginPath(pathname)) {
    if (!authed) return { kind: "next" };
    return { kind: "redirect", location: safeNext(new URLSearchParams(search).get("next")) ?? `/${locale}` };
  }
  if (!available) return { kind: "unavailable" };
  if (authed) return { kind: "next" };
  return api ? { kind: "unauthorized" } : { kind: "redirect", location: loginUrl(locale!, pathname + search) };
}
