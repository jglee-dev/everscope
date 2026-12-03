"use client";

import { useEffect, useRef } from "react";

const boxes = (form: HTMLFormElement | null | undefined) => [...(form?.querySelectorAll<HTMLInputElement>('input[name="instance"]') ?? [])];

/** Header checkbox that toggles every `instance` checkbox in its form and mirrors their state (incl. indeterminate). */
export default function InstanceSelectAll({ label, ids }: { label: string; ids: string }) {
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const box = ref.current;
    const form = box?.form;
    if (!box || !form) return;
    const sync = (e?: Event) => {
      if (e?.target === box) return; // our own click already set the state
      const all = boxes(form);
      const n = all.filter((i) => i.checked).length;
      box.checked = n > 0 && n === all.length;
      box.indeterminate = n > 0 && n < all.length;
    };
    sync();
    form.addEventListener("change", sync);
    return () => form.removeEventListener("change", sync);
  }, [ids]); // re-sync when AutoRefresh adds or removes rows
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      title={label}
      onChange={(e) => boxes(e.currentTarget.form).forEach((i) => (i.checked = e.currentTarget.checked))}
      className="size-4 accent-sky-600"
    />
  );
}
