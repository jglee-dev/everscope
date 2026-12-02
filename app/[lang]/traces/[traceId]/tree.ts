// Plain module shared by the server page and the client waterfall.
export type Span = {
  SpanId: string;
  ParentSpanId: string;
  ServiceName: string;
  Instance: string; // service.instance.id, "" if not reported
  SpanName: string;
  SpanKind: string;
  StatusCode: string;
  StatusMessage: string;
  Duration: number; // ns
  StartNs: number; // offset from the trace's first span
  StartMs: number; // epoch ms
  SpanAttributes: Record<string, string>;
  ResourceAttributes: Record<string, string>;
  EventNames: string[];
  EventTimesMs: number[];
  EventAttrs: Record<string, string>[];
};

/** Depth-first order by ParentSpanId, siblings by start; spans whose parent is missing go to the top level. */
export function buildTree<S extends { SpanId: string; ParentSpanId: string; StartNs: number }>(spans: S[]) {
  const ids = new Set(spans.map((s) => s.SpanId));
  const children = new Map<string, S[]>();
  for (const s of [...spans].sort((a, b) => a.StartNs - b.StartNs)) {
    const key = ids.has(s.ParentSpanId) ? s.ParentSpanId : "";
    if (!children.has(key)) children.set(key, []);
    children.get(key)!.push(s);
  }
  const out: (S & { depth: number })[] = [];
  const walk = (id: string, depth: number) => {
    for (const s of children.get(id) ?? []) {
      out.push({ ...s, depth });
      walk(s.SpanId, depth + 1);
    }
  };
  walk("", 0);
  return out;
}

// Full class names so Tailwind can see them.
const PALETTE = ["bg-sky-500", "bg-emerald-500", "bg-violet-500", "bg-amber-500", "bg-pink-500", "bg-teal-500"];
export const serviceColor = (services: string[], name: string) =>
  PALETTE[Math.max(0, services.indexOf(name)) % PALETTE.length];

export type TraceLog = { ms: number; SpanId: string; SeverityNumber: number; ServiceName: string; Instance: string; Body: string };

/** Service detail link, scoped to the instance when known. */
export const serviceHref = (locale: string, service: string, instance: string) =>
  `/${locale}/services/${encodeURIComponent(service)}${instance ? `?instance=${encodeURIComponent(instance)}` : ""}`;

/** Per span: how many logs it has and the highest SeverityNumber among them. */
export function logsBySpan(logs: Pick<TraceLog, "SpanId" | "SeverityNumber">[]) {
  const out = new Map<string, { n: number; max: number }>();
  for (const l of logs) {
    const s = out.get(l.SpanId) ?? { n: 0, max: 0 };
    out.set(l.SpanId, { n: s.n + 1, max: Math.max(s.max, l.SeverityNumber) });
  }
  return out;
}
