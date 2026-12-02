"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ChevronRightIcon, InstanceIcon, ServiceIcon } from "@/components/icons";
import type { Scope } from "@/lib/scope";
import { currentScope, scopeHref } from "./scope-url";

export type ServiceOption = { name: string; instances: { id: string; stale: boolean }[] };
type T = { label: string; service: string; instance: string; allServices: string; allInstances: string; stale: string; needsService: string };

const labelClass = "sr-only shrink-0 whitespace-nowrap text-black/60 sm:not-sr-only dark:text-white/60";
const selectClass =
  "w-full min-w-0 truncate rounded border border-black/15 bg-transparent py-1 pr-2 pl-7 disabled:opacity-50 dark:border-white/15";

/** Header SERVICE > INSTANCE selector. The URL is the state: changing it navigates (see scope-url.ts). */
export default function ScopePicker({ services, t }: { services: ServiceOption[]; t: T }) {
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const cur = currentScope(pathname, sp);
  const go = (next: Scope) => router.push(scopeHref(pathname, sp, next));

  // Keep a scope from the URL selectable even if it has not been seen in the last 15 minutes.
  const names = services.map((s) => s.name);
  if (cur.service && !names.includes(cur.service)) names.push(cur.service);
  const instances = services.find((s) => s.name === cur.service)?.instances ?? [];
  const options = cur.instance && !instances.some((i) => i.id === cur.instance) ? [...instances, { id: cur.instance, stale: true }] : instances;

  return (
    <div role="group" aria-label={t.label} // Below sm: its own full row under the menu/theme/language row; text labels become screen-reader only (icons stay).
      className="order-last flex min-w-0 basis-full items-center gap-2 text-sm sm:order-none sm:flex-1 sm:basis-auto">
      <label className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none" title={t.service}>
        <span className={labelClass}>{t.service}</span>
        <span className="relative flex min-w-0 flex-1 items-center sm:w-44 sm:flex-none">
          <select value={cur.service ?? ""} onChange={(e) => go({ service: e.target.value || undefined })} className={selectClass}>
            <option value="">{t.allServices}</option>
            {names.map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <ServiceIcon className="pointer-events-none absolute left-2 size-4 text-black/60 dark:text-white/60" />
        </span>
      </label>
      <ChevronRightIcon className="size-4 shrink-0 text-black/30 dark:text-white/30" />
      <label className="flex min-w-0 flex-1 items-center gap-2 sm:flex-none" title={cur.service ? t.instance : t.needsService}>
        <span className={labelClass}>{t.instance}</span>
        {/* Fixed width: long stale ids would otherwise make the header jump between pages. */}
        <span className="relative flex min-w-0 flex-1 items-center sm:w-56 sm:flex-none">
          <select
            value={cur.instance ?? ""}
            disabled={!cur.service}
            title={cur.service ? undefined : t.needsService}
            onChange={(e) => go({ service: cur.service, instance: e.target.value || undefined })}
            className={selectClass}
          >
            <option value="">{t.allInstances}</option>
            {options.map((i) => (
              <option key={i.id} value={i.id}>
                {i.stale ? `${i.id} (${t.stale})` : i.id}
              </option>
            ))}
          </select>
          <InstanceIcon className="pointer-events-none absolute left-2 size-4 text-black/60 dark:text-white/60" />
        </span>
      </label>
    </div>
  );
}
