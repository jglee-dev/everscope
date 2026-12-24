// Browser smoke test of every page, as checked by hand: loads, no errors, fits one screen (1440x900 and the smallest fit screen, 1280x800), /en has no Korean.
import { expect, test, type Locator, type Page } from "@playwright/test";
import * as alertsPage from "../i18n/alerts-page.ts";
import * as channels from "../i18n/channels.ts";
import * as common from "../i18n/common.ts";
import * as errors from "../i18n/errors.ts";
import * as logs from "../i18n/logs.ts";
import * as slo from "../i18n/slo.ts";
import * as status from "../i18n/status.ts";
import * as time from "../i18n/time.ts";
import * as users from "../i18n/users.ts";
import * as xview from "../i18n/xview.ts";
import { AUTH } from "./auth-paths.ts";

const LANGS = ["ko", "en"] as const;
type Lang = (typeof LANGS)[number];

const PAGES = [
  "",
  "/topology",
  "/active",
  "/traces",
  "/endpoints",
  "/errors",
  "/errors?status=resolved",
  "/errors?status=ignored",
  "/errors?status=all",
  "/calls?kind=sql",
  "/calls?kind=http",
  "/logs",
  "/slo",
  "/alerts",
  "/alerts/settings",
  "/alerts/channels",
  "/settings/users",
  "/settings/status",
  "/account",
  "/services/kotlin-api",
];

// Absolute from/to (unix s) for the last 30 minutes ("{win}", filled in per test so titles stay stable), and the 7-day preset that reads the rollup.
const WINDOWS = [
  ...["/services/kotlin-api", "/endpoints", "/calls", "/errors", "/traces", "/logs"].map((p) => `${p}?{win}`),
  "/services/kotlin-api?range=7d",
];
const withWindow = (path: string) => {
  const now = Math.floor(Date.now() / 1000);
  return path.replace("{win}", `from=${now - 1800}&to=${now}`);
};

// List page -> the section its row links open.
const DETAILS = [
  ["/traces", "traces"],
  ["/endpoints", "endpoints"],
  ["/errors", "errors"],
  ["/calls?kind=sql", "calls"],
  ["/calls?kind=http", "calls"],
] as const;

// What the app shows when a segment or query fails (error.tsx, client polling, the status page) or a from/to is rejected.
const FAILED = LANGS.flatMap((l) => [common[l].error, xview[l].loadError, logs[l].liveError, time[l].ignored, status[l].unread, status[l].dbDown]);
const LOADING = new RegExp(LANGS.map((l) => common[l].loading).join("|"));
// Suspense fallbacks are animate-pulse blocks; the live-tail dot (rounded-full) pulses for good.
const SKELETON = ".animate-pulse:not(.rounded-full)";
// shortcut: Next 16.4's dev-only instant-navigation validation (cacheComponents) logs this at random on pages that render fine;
// `next start` (CI) never does. Drop the filter once a Next upgrade stops it.
const DEV_NOISE = /Could not validate `instant`/;
const HANGUL = /[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/;

/** Load `url` and run every check; returns once the page has settled. */
async function visit(page: Page, url: string, lang: Lang) {
  const problems: string[] = [];
  const onError = (e: Error) => problems.push(`pageerror: ${e.message}`);
  const onConsole = (m: { type(): string; text(): string }) => m.type() === "error" && !DEV_NOISE.test(m.text()) && problems.push(`console: ${m.text()}`);
  page.on("pageerror", onError);
  page.on("console", onConsole);
  try {
    const res = await page.goto(url);
    expect(res?.ok(), `${url}: HTTP ${res?.status()}`).toBe(true);
    expect(new URL(page.url()).pathname, `${url} redirected to login`).not.toMatch(/\/login$/);

    await expect(page.locator(SKELETON)).toHaveCount(0, { timeout: 30_000 });
    await expect(page.getByText(LOADING)).toHaveCount(0);
    // shortcut: pages that poll (X-View, live tail) never go idle; 5s is enough for their first round.
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => {});

    const text = await page.evaluate(() => document.body.innerText);
    for (const s of FAILED) expect(text, `${url} shows "${s}"`).not.toContain(s);

    const size = await page.evaluate(() => {
      const d = document.documentElement;
      return { sh: d.scrollHeight, h: innerHeight, sw: d.scrollWidth, w: innerWidth };
    });
    expect(size.sh, `${url} scrolls vertically`).toBeLessThanOrEqual(size.h + 1);
    expect(size.sw, `${url} scrolls horizontally`).toBeLessThanOrEqual(size.w + 1);

    if (lang === "en") {
      const korean = text.replaceAll(common.ko.localeNames.ko, "").split("\n").filter((line) => HANGUL.test(line));
      expect(korean, `${url} has Korean text`).toEqual([]);
    }
    expect(problems, `${url} logged errors`).toEqual([]);
  } finally {
    page.off("pageerror", onError);
    page.off("console", onConsole);
  }
}

test.describe.configure({ mode: "parallel" });

for (const lang of LANGS) {
  test.describe(`admin ${lang}`, () => {
    for (const path of [...PAGES, ...WINDOWS]) test(`/${lang}${path}`, ({ page }) => visit(page, `/${lang}${withWindow(path)}`, lang));

    for (const [list, section] of DETAILS) {
      test(`/${lang}${list} -> first ${section} detail`, async ({ page }) => {
        await visit(page, `/${lang}${list}`, lang);
        const link = page.locator(`main a[href^="/${lang}/${section}/"]`).first();
        const href = (await link.count()) ? await link.getAttribute("href") : null;
        test.skip(!href, `${list} has no rows to open`);
        await visit(page, href!, lang);
      });
    }
  });
}

test.describe("without a session", () => {
  test.use({ storageState: { cookies: [], origins: [] } });
  test("/api/health is public and says only the documented enums", async ({ request }) => {
    const res = await request.get("/api/health", { maxRedirects: 0 });
    expect(res.status()).toBe(200); // the sample stack is sending
    expect(res.headers()["cache-control"]).toBe("no-store");
    expect(await res.json()).toEqual({ status: "ok", database: "ok", ingest: "ok" });
    expect((await request.get("/api/xview", { maxRedirects: 0 })).status()).toBe(401);
  });
});

// Admin-only controls (the server actions check again): rendered for admins, absent for viewers, who get the read-only note.
const ADMIN_ONLY: { path: string; control: (page: Page, lang: Lang) => Locator; readOnly: boolean }[] = [
  { path: "", control: (p, l) => p.locator(`a[href="/${l}/settings/users"]`), readOnly: false },
  { path: "/settings/users", control: (p, l) => p.getByRole("form", { name: users[l].addTitle }), readOnly: true },
  { path: "/alerts/settings", control: (p, l) => p.getByRole("button", { name: alertsPage[l].set.save, exact: true }), readOnly: true },
  { path: "/alerts/channels", control: (p, l) => p.getByRole("form", { name: channels[l].addTitle }), readOnly: true },
  { path: "/slo", control: (p, l) => p.locator("summary", { hasText: slo[l].add }), readOnly: true },
];

for (const role of ["admin", "viewer"] as const) {
  test.describe(`${role} access`, () => {
    test.use({ storageState: AUTH[role] });
    for (const lang of LANGS) {
      for (const { path, control, readOnly } of ADMIN_ONLY) {
        test(`/${lang}${path || "/"} admin controls`, async ({ page }) => {
          await visit(page, `/${lang}${path}`, lang);
          if (role === "admin") await expect(control(page, lang).first()).toBeVisible();
          else {
            await expect(control(page, lang)).toHaveCount(0);
            if (readOnly) await expect(page.getByText(users[lang].readOnly)).toBeVisible();
          }
        });
      }
      // Error triage controls on the first error group's page (read-only here: nothing is clicked).
      test(`/${lang}/errors/<id> admin controls`, async ({ page }) => {
        await visit(page, `/${lang}/errors?status=all`, lang);
        const link = page.locator(`main a[href^="/${lang}/errors/"]`).first();
        const href = (await link.count()) ? await link.getAttribute("href") : null;
        test.skip(!href, "no error groups to open");
        await visit(page, href!, lang);
        const control = page.getByRole("button", { name: errors[lang].ops.assign, exact: true });
        if (role === "admin") await expect(control).toBeVisible();
        else {
          await expect(control).toHaveCount(0);
          await expect(page.getByText(users[lang].readOnly)).toBeVisible();
        }
      });
      if (role === "viewer") for (const path of PAGES) test(`/${lang}${path} loads`, ({ page }) => visit(page, `/${lang}${path}`, lang));
    }
  });
}
