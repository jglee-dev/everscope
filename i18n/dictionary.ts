// Server Components only: next/root-params fails the build if imported from a Client Component.
// Client Components receive their strings (and locale) as props.
import { lang } from "next/root-params";
import { notFound } from "next/navigation";
import { hasLocale, type Locale } from "./config";
import * as common from "./common";
import * as services from "./services";
import * as service from "./service";
import * as trace from "./trace";
import * as xview from "./xview";
import * as runtime from "./runtime";
import * as traffic from "./traffic";
import * as hotspots from "./hotspots";
import * as resources from "./resources";
import * as logs from "./logs";
import * as topology from "./topology";
import * as auth from "./auth";
import * as errors from "./errors";
import * as calls from "./calls";
import * as traces from "./traces";
import * as endpoints from "./endpoints";
import * as alertsPage from "./alerts-page";
import * as channels from "./channels";
import * as users from "./users";
import * as slo from "./slo";
import * as time from "./time";
import * as active from "./active";
import * as anomaly from "./anomaly";
import * as status from "./status";

export async function getLocale(): Promise<Locale> {
  const value = await lang();
  if (!hasLocale(value)) notFound();
  return value;
}

export async function getDictionary() {
  const l = await getLocale();
  return {
    common: common[l],
    services: services[l],
    service: service[l],
    trace: trace[l],
    xview: xview[l],
    runtime: runtime[l],
    traffic: traffic[l],
    hotspots: hotspots[l],
    resources: resources[l],
    logs: logs[l],
    topology: topology[l],
    auth: auth[l],
    errors: errors[l],
    calls: calls[l],
    traces: traces[l],
    endpoints: endpoints[l],
    alertsPage: alertsPage[l],
    channels: channels[l],
    users: users[l],
    slo: slo[l],
    time: time[l],
    active: active[l],
    anomaly: anomaly[l],
    status: status[l],
  };
}

export type Dictionary = Awaited<ReturnType<typeof getDictionary>>;
