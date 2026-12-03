// Stateless session cookie: base64url(JSON {u, iat, exp}) + "." + base64url(HMAC-SHA256(AUTH_SECRET)).
// Web Crypto only (no node:crypto), so proxy.ts and the server code share it.
export const SESSION_COOKIE = "everscope_session";
export const SESSION_TTL_SEC = 12 * 60 * 60;
export const USERNAME_RE = /^[a-z0-9._-]{3,64}$/;

export type Session = { u: string; iat: number; exp: number };

const enc = new TextEncoder();
const keys = new Map<string, Promise<CryptoKey>>();

function hmacKey(secret: string): Promise<CryptoKey> {
  let key = keys.get(secret);
  if (!key) {
    key = crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    keys.set(secret, key);
  }
  return key;
}

export async function signSession(username: string, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<string> {
  const payload = Buffer.from(JSON.stringify({ u: username, iat: nowSec, exp: nowSec + SESSION_TTL_SEC })).toString("base64url");
  const sig = await crypto.subtle.sign("HMAC", await hmacKey(secret), enc.encode(payload));
  return `${payload}.${Buffer.from(sig).toString("base64url")}`;
}

/** The session if the signature is valid (constant-time, via subtle.verify) and it has not expired; otherwise null. */
export async function verifySession(token: string | undefined, secret: string, nowSec = Math.floor(Date.now() / 1000)): Promise<Session | null> {
  const [payload, sig, extra] = (token ?? "").split(".");
  if (!payload || !sig || extra !== undefined) return null;
  const ok = await crypto.subtle.verify("HMAC", await hmacKey(secret), Buffer.from(sig, "base64url"), enc.encode(payload));
  if (!ok) return null;
  try {
    const s = JSON.parse(Buffer.from(payload, "base64url").toString()) as Session;
    const valid = typeof s.u === "string" && USERNAME_RE.test(s.u) && Number.isInteger(s.iat) && Number.isInteger(s.exp);
    return valid && s.exp > nowSec && s.iat <= nowSec + 60 ? s : null;
  } catch {
    return null;
  }
}

// proxy.ts and the app are bundled separately; the dev fallback secret must be shared through the process.
const g = globalThis as { __everscopeDevSecret?: string; __everscopeSecretLogged?: boolean };

/**
 * AUTH_SECRET (>= 32 chars). Without it: production fails closed (null → 503, login impossible);
 * development uses a random per-process secret, so sessions reset when the server restarts.
 */
export function authSecret(): string | null {
  const s = process.env.AUTH_SECRET;
  if (s && s.length >= 32) return s;
  const prod = process.env.NODE_ENV === "production";
  if (!g.__everscopeSecretLogged) {
    g.__everscopeSecretLogged = true;
    if (prod) console.error("[auth] AUTH_SECRET is missing or shorter than 32 characters: every protected request answers 503 and login is disabled.");
    else console.warn("[auth] AUTH_SECRET is not set (or < 32 chars): using a random per-process secret; sessions end when the dev server restarts.");
  }
  if (prod) return null;
  g.__everscopeDevSecret ??= Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("base64url");
  return g.__everscopeDevSecret;
}
