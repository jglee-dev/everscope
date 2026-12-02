import { registerOTel } from "@vercel/otel";

export function register() {
  // @vercel/otel only exports via OTLP when this is set; default to the local collector.
  process.env.OTEL_EXPORTER_OTLP_ENDPOINT ??= "http://localhost:4318";
  registerOTel({ serviceName: "everscope" });
}
