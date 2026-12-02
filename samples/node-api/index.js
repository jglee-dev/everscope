// CommonJS on purpose: OTel's --require hook patches require(), ESM would need a loader.
const express = require("express");

const kotlinApi = process.env.KOTLIN_API_URL ?? "http://localhost:8080";
const app = express();

app.get("/order", async (_req, res) => {
  const r = await fetch(`${kotlinApi}/orders/${Math.floor(Math.random() * 100)}`);
  res.status(r.status).json(await r.json());
});

app.listen(3001, () => console.log("node-api on :3001"));
