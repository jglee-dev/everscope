import { query } from "@/lib/clickhouse";
import { getDictionary } from "@/i18n/dictionary";
import { INSTANCE_COL, INSTANCE_STALE_SEC } from "@/lib/scope";
import ScopePicker, { type ServiceOption } from "./scope-picker";

type Row = { service: string; instance: string; stale: number };

// Services and their instances seen in the last 15 minutes, from any signal.
const SQL = `
SELECT ServiceName AS service, inst AS instance, max(ts) < now() - INTERVAL {stale:UInt32} SECOND AS stale
FROM (
  SELECT ServiceName, ${INSTANCE_COL} AS inst, max(Timestamp) AS ts FROM otel_traces
  WHERE Timestamp >= now() - INTERVAL 15 MINUTE GROUP BY ServiceName, inst
  UNION ALL
  SELECT ServiceName, ${INSTANCE_COL}, max(Timestamp) FROM otel_logs
  WHERE Timestamp >= now() - INTERVAL 15 MINUTE GROUP BY ServiceName, ${INSTANCE_COL}
  UNION ALL
  SELECT ServiceName, ${INSTANCE_COL}, max(TimeUnix) FROM otel_metrics_gauge
  WHERE TimeUnix >= now() - INTERVAL 15 MINUTE GROUP BY ServiceName, ${INSTANCE_COL}
)
WHERE service != ''
GROUP BY service, instance
ORDER BY service, instance`;

export default async function ScopeSelector({ t }: { t: React.ComponentProps<typeof ScopePicker>["t"] }) {
  // The selector is in the layout: a ClickHouse outage must not take every page down with it.
  const [rows, { common }] = await Promise.all([query<Row>(SQL, { stale: INSTANCE_STALE_SEC }).catch(() => [] as Row[]), getDictionary()]);
  const services: ServiceOption[] = [];
  for (const r of rows) {
    if (services.at(-1)?.name !== r.service) services.push({ name: r.service, instances: [] });
    if (r.instance) services.at(-1)!.instances.push({ id: r.instance, stale: r.stale === 1 });
  }
  return <ScopePicker services={services} t={t} multi={common.multiSelect} />;
}

export function ScopeSkeleton() {
  return <div className="order-last h-8 basis-full sm:order-none sm:max-w-xl sm:flex-1 sm:basis-auto animate-pulse rounded bg-black/5 dark:bg-white/5" />;
}
