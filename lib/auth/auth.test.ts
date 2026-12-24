import { test } from "node:test";
import assert from "node:assert/strict";
import { decide, safeNext, withLocale } from "./guard.ts";
import { hashPassword, verifyPassword } from "./password.ts";
import { clientIp, FailureLimiter, loginLimits } from "./rate-limit.ts";
import { SESSION_TTL_SEC, signSession, verifySession } from "./session.ts";

const SECRET = "s".repeat(32);

test("session: round trip, tamper, expiry, wrong secret", async () => {
  const now = 1_800_000_000;
  const token = await signSession("admin", SECRET, now);
  assert.equal((await verifySession(token, SECRET, now + 10))?.u, "admin");

  const [payload, sig] = token.split(".");
  const forged = Buffer.from(JSON.stringify({ u: "root", iat: now, exp: now + SESSION_TTL_SEC })).toString("base64url");
  assert.equal(await verifySession(`${forged}.${sig}`, SECRET, now), null);
  assert.equal(await verifySession(`${payload}.${sig.slice(0, -2)}AA`, SECRET, now), null);
  assert.equal(await verifySession(`${token}.x`, SECRET, now), null);
  assert.equal(await verifySession("garbage", SECRET, now), null);
  assert.equal(await verifySession(undefined, SECRET, now), null);

  assert.equal(await verifySession(token, SECRET, now + SESSION_TTL_SEC), null);
  assert.equal(await verifySession(token, "t".repeat(32), now), null);
});

test("safeNext: keeps relative paths, rejects open redirects", () => {
  assert.equal(safeNext("/ko"), "/ko");
  assert.equal(safeNext("/ko/logs?service=a&x=1"), "/ko/logs?service=a&x=1");
  for (const bad of [
    "//evil.com",
    "/\\evil.com",
    "/\\/evil.com",
    "https://evil.com",
    "javascript:alert(1)",
    "evil.com",
    "/\t/evil.com",
    "/\n/evil.com",
    "",
    null,
    "/ko/login", // would loop
    "/en/login?next=/ko",
    // dot segments normalize to a protocol-relative "//evil.com"
    "/.//evil.com",
    "/x/..//evil.com",
    "/%2E//evil.com",
    "/..//evil.com",
  ]) {
    assert.equal(safeNext(bad), null, String(bad));
  }
  // Still-encoded slashes stay a same-origin path.
  assert.equal(safeNext("/%2F%2Fevil.com"), "/%2F%2Fevil.com");
  assert.equal(withLocale("/ko/logs?x=1", "en"), "/en/logs?x=1");
  assert.equal(withLocale("/ko", "en"), "/en");
  assert.equal(withLocale("/kor/x", "en"), "/kor/x");
});

test("password: hash and verify", async () => {
  const hash = await hashPassword("correct horse battery");
  assert.match(hash, /^scrypt\$32768\$8\$1\$[\w-]+\$[\w-]+$/);
  assert.notEqual(hash, await hashPassword("correct horse battery")); // per-user salt
  assert.equal(await verifyPassword("correct horse battery", hash), true);
  assert.equal(await verifyPassword("correct horse batterY", hash), false);
  assert.equal(await verifyPassword("x", "md5$abc"), false);
});

test("rate limiter: blocks after the limit until the window passes", () => {
  const l = new FailureLimiter(3, 1000);
  for (let i = 0; i < 3; i++) {
    assert.equal(l.blocked("k", 0), false);
    l.fail("k", 0);
  }
  assert.equal(l.blocked("k", 500), true);
  assert.equal(l.blocked("other", 500), false);
  assert.equal(l.blocked("k", 1000), false);
  l.fail("k", 1000); // new window
  assert.equal(l.blocked("k", 1001), false);
  l.clear("k");
  assert.equal(l.blocked("k", 1001), false);
});

test("loginLimits: attempts in flight count up front; success gives them back", () => {
  const ip = "203.0.113.9", user = "race_u";
  let passed = 0;
  // 50 concurrent attempts: each checks blocked() and reserves before any password check finishes.
  for (let i = 0; i < 50; i++) {
    if (loginLimits.blocked(ip, user)) continue;
    passed++;
    loginLimits.reserve(ip, user);
  }
  assert.equal(passed, 5);
  const ip2 = "203.0.113.10";
  for (let i = 0; i < 10; i++) {
    loginLimits.reserve(ip2, "ok_u");
    loginLimits.succeed(ip2, "ok_u");
  }
  assert.equal(loginLimits.blocked(ip2, "ok_u"), false);
});

test("clientIp: proxy-appended entry only with TRUST_PROXY", () => {
  assert.equal(clientIp("1.1.1.1, 10.0.0.1", true), "10.0.0.1");
  assert.equal(clientIp("1.1.1.1, 10.0.0.1", false), "1.1.1.1");
  assert.equal(clientIp(null, false), "unknown");
});

test("decide: locale redirect, public login, API 401, page redirect", () => {
  const base = { search: "", acceptLanguage: "en-US,en;q=0.9", authed: false, available: true };
  const d = (pathname: string, o: Partial<typeof base> = {}) => decide({ ...base, pathname, ...o });

  assert.deepEqual(d("/"), { kind: "redirect", location: "/en/login?next=%2Fen" });
  assert.deepEqual(d("/", { authed: true }), { kind: "redirect", location: "/en" });
  assert.deepEqual(d("/logs", { search: "?q=1", authed: true }), { kind: "redirect", location: "/en/logs?q=1" });
  assert.deepEqual(d("/login"), { kind: "redirect", location: "/en/login" });

  assert.deepEqual(d("/ko/login"), { kind: "next" });
  assert.deepEqual(d("/ko/login", { authed: true }), { kind: "redirect", location: "/ko" });
  assert.deepEqual(d("/ko/login", { authed: true, search: "?next=%2Fko%2Flogs" }), { kind: "redirect", location: "/ko/logs" });
  assert.deepEqual(d("/ko/login", { authed: true, search: "?next=%2F%2Fevil.com" }), { kind: "redirect", location: "/ko" });

  assert.deepEqual(d("/ko/logs", { search: "?service=a" }), { kind: "redirect", location: "/ko/login?next=%2Fko%2Flogs%3Fservice%3Da" });
  assert.deepEqual(d("/ko/services/my.svc"), { kind: "redirect", location: "/ko/login?next=%2Fko%2Fservices%2Fmy.svc" });
  assert.deepEqual(d("/ko/logs", { authed: true }), { kind: "next" });
  assert.deepEqual(d("/api/xview"), { kind: "unauthorized" });
  assert.deepEqual(d("/api/xview", { authed: true }), { kind: "next" });

  assert.deepEqual(d("/api/xview", { available: false }), { kind: "unavailable" });
  assert.deepEqual(d("/ko", { available: false }), { kind: "unavailable" });
  assert.deepEqual(d("/ko/login", { available: false }), { kind: "next" });
});

test("decide: /api/health is public, and only that exact path", () => {
  const d = (pathname: string, available = true) => decide({ pathname, search: "", acceptLanguage: null, authed: false, available }).kind;
  assert.equal(d("/api/health"), "next");
  assert.equal(d("/api/health", false), "next", "without AUTH_SECRET too");
  for (const p of ["/api/health/", "/api/health/x", "/api/healthz", "/api/Health", "/api/%68ealth", "/api/health%2f..%2flogs", "/api//health", "/api"]) {
    assert.equal(d(p), "unauthorized", p);
  }
  for (const p of ["/health", "/ko/api/health", "//api/health"]) assert.equal(d(p), "redirect", p);
});
