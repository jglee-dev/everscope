export async function register() {
  // The alert scheduler is Node-only; keep it out of the edge bundle.
  if (process.env.NEXT_RUNTIME === "nodejs" && process.env.TEAMS_WEBHOOK_URL) {
    const { startAlerts } = await import("./lib/alerts-run");
    startAlerts();
  }
}
