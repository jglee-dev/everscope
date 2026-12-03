// CommonJS on purpose: OTel's --require hook patches require(), ESM would need a loader.
const express = require("express");
// pino records are forwarded to OTel (with trace ids) by the pino auto-instrumentation.
const log = require("pino")();

// Client-side load balancing across kotlin-api instances.
const kotlinApis = (process.env.KOTLIN_API_URLS ?? "http://localhost:8080").split(",");
const app = express();

app.get("/order", async (_req, res) => {
  const id = Math.floor(Math.random() * 100);
  const upstream = kotlinApis[Math.floor(Math.random() * kotlinApis.length)];
  const r = await fetch(`${upstream}/orders/${id}`);
  if (r.ok) log.info({ id }, "order proxied");
  else log.error({ id, status: r.status, upstream }, "upstream kotlin-api failed");
  res.status(r.status).json(await r.json());
});

app.listen(3001, () => log.info("node-api on :3001"));
