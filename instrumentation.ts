export async function register() {
  // Node-only background work; keep it out of the edge bundle. Neither may block or crash startup.
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { startRollups } = await import("./lib/rollups");
  startRollups();
  if (process.env.TEAMS_WEBHOOK_URL) {
    const { startAlerts } = await import("./lib/alerts-run");
    startAlerts();
  }
}
