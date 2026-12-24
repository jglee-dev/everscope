// `pnpm alerts:test`: send one sample card marked TEST to TEAMS_WEBHOOK_URL. Prints only the outcome, never the URL.
import { buildCard, envOptions, SAMPLE_ALERT, send, webhookUrl } from "../lib/alerts.ts";

const url = webhookUrl(process.env.TEAMS_WEBHOOK_URL);
if (!url) {
  console.error("TEAMS_WEBHOOK_URL is not set or not an https URL");
  process.exit(1);
}

const card = buildCard(SAMPLE_ALERT, { ...envOptions(), test: true });
try {
  console.log(`OK: webhook answered ${await send(url, card)}`);
} catch (err) {
  console.error(`FAILED: ${(err as Error).message}`);
  process.exitCode = 1;
}
