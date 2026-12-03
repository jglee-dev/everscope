// `pnpm alerts:test`: send one sample card marked TEST to TEAMS_WEBHOOK_URL. Prints only the outcome, never the URL.
import { alertLocale, buildCard, send, webhookUrl } from "../lib/alerts.ts";

const url = webhookUrl(process.env.TEAMS_WEBHOOK_URL);
if (!url) {
  console.error("TEAMS_WEBHOOK_URL is not set or not an https URL");
  process.exit(1);
}

const card = buildCard(
  { key: "test", rule: "service_critical", state: "firing", service: "sample-api", instance: "sample-api-1", n: 1234, errorPct: 7.5, p95: 2450 },
  { locale: alertLocale(process.env.ALERT_LOCALE), baseUrl: process.env.EVERSCOPE_URL || "http://localhost:3000", test: true },
);
try {
  console.log(`OK: webhook answered ${await send(url, card)}`);
} catch (err) {
  console.error(`FAILED: ${(err as Error).message}`);
  process.exitCode = 1;
}
