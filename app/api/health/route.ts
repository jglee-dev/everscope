import { io } from "next/cache";
import { health } from "@/lib/health";

/** Public (no session, see lib/auth/guard.ts) for external uptime checkers: 200 = fine, 503 = ClickHouse down or telemetry stopped. */
export async function GET() {
  await io(); // keeps the check out of the build-time prerender
  const h = await health();
  return Response.json(h, { status: h.status === "ok" ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
