import { NextResponse, type NextRequest } from "next/server";
import { decide } from "@/lib/auth/guard";
import { authSecret, SESSION_COOKIE, verifySession } from "@/lib/auth/session";
import { stillEnabled } from "@/lib/auth/users";

// Locale redirect (/services/x → /{locale}/services/x by Accept-Language) and the login guard; the rules live in lib/auth/guard.ts.
export async function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const secret = authSecret();
  const token = request.cookies.get(SESSION_COOKIE)?.value;
  const session = secret && token ? await verifySession(token, secret) : null;
  // A disabled or removed user counts as signed out (cached lookup, see stillEnabled).
  const authed = !!session && (await stillEnabled(session.u));
  const d = decide({ pathname, search, acceptLanguage: request.headers.get("accept-language"), authed, available: !!secret });
  switch (d.kind) {
    case "next":
      return;
    case "redirect": {
      const res = NextResponse.redirect(new URL(d.location, request.url));
      if (secret && token && !authed) res.cookies.delete(SESSION_COOKIE); // expired, forged or disabled: drop it
      return res;
    }
    case "unauthorized":
      return Response.json({ error: "unauthorized" }, { status: 401 });
    case "unavailable":
      return new Response("Authentication is not configured (AUTH_SECRET). See the server log.", { status: 503 });
  }
}

export const config = {
  // Everything except Next internals and the app icons (app/favicon.ico, icon.svg, apple-icon.png: public, and the
  // login page needs them before sign-in); route handlers (/api/*) and Server Actions included.
  matcher: ["/((?!_next/|__nextjs|favicon\\.ico$|icon\\.svg$|apple-icon\\.png$).*)"],
};
