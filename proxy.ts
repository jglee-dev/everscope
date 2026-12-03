import { NextResponse, type NextRequest } from "next/server";
import { locales, pickLocale } from "@/i18n/config";

// Redirect locale-less paths (/services/x) to /{locale}/services/x based on Accept-Language.
export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  if (locales.some((l) => pathname === `/${l}` || pathname.startsWith(`/${l}/`))) return;

  request.nextUrl.pathname = `/${pickLocale(request.headers.get("accept-language"))}${pathname}`;
  return NextResponse.redirect(request.nextUrl);
}

export const config = {
  // Skip Next internals, route handlers and files with an extension (favicon.ico, *.svg).
  matcher: ["/((?!_next|api|.*\\..*).*)"],
};
