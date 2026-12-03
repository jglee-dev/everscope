"use client";

import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import CheckboxSelect, { type CheckboxSelectStrings } from "@/components/checkbox-select";
import type { LogStrings } from "./log-row";

/**
 * Service select + instance group of the log filter form. The instance options belong to the service the page was
 * loaded with, so picking another service disables (and so drops) the instances until the form is applied.
 * The picked instances travel as repeated hidden `instance` inputs; applying the picker submits the form.
 */
export default function ScopeFields({
  services,
  instances,
  service,
  selected,
  field,
  t,
  multi,
}: {
  services: string[];
  instances: { id: string; stale: number }[];
  service?: string;
  selected: string[];
  field: string;
  t: LogStrings;
  multi: CheckboxSelectStrings;
}) {
  const [picked, setPicked] = useState(service ?? "");
  const [group, setGroup] = useState(selected);
  const box = useRef<HTMLDivElement>(null);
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
      <div ref={box} className="flex flex-col gap-1 text-xs">
        <span className="opacity-70" aria-hidden="true">{t.instance}</span>
        <CheckboxSelect
          label={t.instance}
          options={instances.map((i) => ({ value: i.id, label: i.stale ? t.instanceNoData.replace("{id}", i.id) : i.id }))}
          value={instanceOff ? [] : group}
          onApply={(next) => {
            flushSync(() => setGroup(next)); // hidden inputs must be in the DOM before the submit
            box.current?.closest("form")?.requestSubmit();
          }}
          strings={multi}
          disabled={instanceOff}
          disabledHint={t.instanceNeedsService}
          className="w-64"
        />
        {!instanceOff && group.map((id) => <input key={id} type="hidden" name="instance" value={id} />)}
      </div>
    </>
  );
}
