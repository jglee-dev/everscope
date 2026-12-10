// shortcut: in-memory, per process; use a shared store (Redis, ClickHouse) when running several replicas.
export class FailureLimiter {
  private hits = new Map<string, { n: number; reset: number }>();
  private limit: number;
  private windowMs: number;
  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  blocked(key: string, now = Date.now()): boolean {
    const h = this.hits.get(key);
    return !!h && h.reset > now && h.n >= this.limit;
  }

  fail(key: string, now = Date.now()): void {
    if (this.hits.size > 10_000) for (const [k, h] of this.hits) if (h.reset <= now) this.hits.delete(k);
    const h = this.hits.get(key);
    if (h && h.reset > now) h.n++;
    else this.hits.set(key, { n: 1, reset: now + this.windowMs });
  }

  /** Give back one counted failure (an attempt reserved up front that turned out to succeed). */
  undo(key: string): void {
    const h = this.hits.get(key);
    if (h && h.n > 0) h.n--;
  }

  clear(key: string): void {
    this.hits.delete(key);
  }
}

const WINDOW = 15 * 60_000;
const byPair = new FailureLimiter(5, WINDOW);
const byIp = new FailureLimiter(20, WINDOW);
// Without TRUST_PROXY the address can be forged (see clientIp), so cap failures per username too.
const byUser = new FailureLimiter(100, WINDOW);

export const loginLimits = {
  blocked: (ip: string, user: string) => byPair.blocked(`${ip}|${user}`) || byIp.blocked(ip) || byUser.blocked(user),
  /** Count the attempt as a failure BEFORE checking the password, so parallel requests cannot all slip past blocked(). */
  reserve(ip: string, user: string) {
    byPair.fail(`${ip}|${user}`);
    byIp.fail(ip);
    byUser.fail(user);
  },
  /** The reserved attempt never reached a password check (e.g. ClickHouse down): give it all back. */
  release(ip: string, user: string) {
    byPair.undo(`${ip}|${user}`);
    byIp.undo(ip);
    byUser.undo(user);
  },
  /** The reserved attempt succeeded: forget the pair, give back the per-IP and per-user count. */
  succeed(ip: string, user: string) {
    byPair.clear(`${ip}|${user}`);
    byIp.undo(ip);
    byUser.undo(user);
  },
};

/** Wrong current passwords on the change-password form, per signed-in user (a stolen session must not become a password oracle). */
export const passwordChangeLimits = new FailureLimiter(5, WINDOW);

/**
 * TRUST_PROXY=1: the rightmost X-Forwarded-For entry, i.e. the one your reverse proxy appended.
 * Otherwise the first entry: Next.js fills the header from the socket address, but only when the client
 * did not send one itself, so a direct client can forge it (the per-username cap still applies).
 * shortcut: Next 16 does not expose the socket address to proxy or Server Actions, so without TRUST_PROXY the
 * per-IP limits only stop clients that do not forge X-Forwarded-For; deploy behind a proxy with TRUST_PROXY=1.
 */
export function clientIp(xff: string | null, trustProxy = process.env.TRUST_PROXY === "1"): string {
  const parts = (xff ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  return (trustProxy ? parts.at(-1) : parts[0]) ?? "unknown";
}
