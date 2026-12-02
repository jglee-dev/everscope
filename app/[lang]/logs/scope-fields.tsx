"use client";

import { useState } from "react";
import type { LogStrings } from "./log-row";

/**
 * Service + instance selects of the log filter form. The instance options belong to the service the page was
 * loaded with, so picking another service disables (and so drops) the instance until the form is applied.
 */
export default function ScopeFields({
  services,
  instances,
  service,
  instance,
  field,
  t,
}: {
  services: string[];
  instances: { id: string; stale: number }[];
  service?: string;
  instance?: string;
  field: string;
  t: LogStrings;
}) {
  const [picked, setPicked] = useState(service ?? "");
  const instanceOff = !picked || picked !== (service ?? "");
  return (
    <>
      <label className="flex flex-col gap-1 text-xs">
        <span className="opacity-70">{t.service}</span>
        <select name="service" value={picked} onChange={(e) => setPicked(e.target.value)} className={field}>
          <option value="">{t.allServices}</option>
          {services.map((n) => (
            <option key={n} value={n}>
              {n}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="opacity-70">{t.instance}</span>
        <select
          name="instance"
          defaultValue={instance ?? ""}
          disabled={instanceOff}
          title={instanceOff ? t.instanceNeedsService : undefined}
          className={`${field} max-w-64 disabled:opacity-50`}
        >
          <option value="">{t.allInstances}</option>
          {instances.map((i) => (
            <option key={i.id} value={i.id}>
              {i.stale ? t.instanceNoData.replace("{id}", i.id) : i.id}
            </option>
          ))}
        </select>
      </label>
    </>
  );
}
