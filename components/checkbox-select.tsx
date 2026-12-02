"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";

export type CheckboxOption = { value: string; label: string; hint?: string; dot?: string };

export type CheckboxSelectStrings = {
  all: string; // shown when nothing is selected ("All instances")
  selected: string; // "{n} selected"
  selectAll: string;
  clear: string;
  apply: string;
};

type Props = {
  label: string; // accessible name of the trigger and the popover
  options: CheckboxOption[];
  value: string[];
  onApply: (next: string[]) => void;
  strings: CheckboxSelectStrings;
  icon?: ReactNode;
  disabled?: boolean;
  disabledHint?: string;
  className?: string;
};

/**
 * Multi-select dropdown with checkboxes. Changes are staged and committed with Apply,
 * so picking several items triggers one navigation. Esc or clicking outside discards them.
 */
export default function CheckboxSelect({ label, options, value, onApply, strings, icon, disabled, disabledHint, className }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(value);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    root.current?.querySelector<HTMLElement>(`[id="${panelId}"] input`)?.focus();
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open, panelId]);

  const summary =
    value.length === 0
      ? strings.all
      : value.length === 1
        ? (options.find((o) => o.value === value[0])?.label ?? value[0])
        : strings.selected.replace("{n}", String(value.length));
  const toggle = (v: string) => setDraft((d) => (d.includes(v) ? d.filter((x) => x !== v) : [...d, v]));
  const commit = () => {
    setOpen(false);
    trigger.current?.focus(); // the focused Apply button unmounts
    // Keep option order so the URL is stable regardless of click order.
    const next = options.map((o) => o.value).filter((v) => draft.includes(v));
    if (next.join("\n") !== value.join("\n")) onApply(next);
  };

  return (
    <div
      ref={root}
      // Tabbing out of the popover discards the draft, like an outside click.
      onBlur={(e) => open && e.relatedTarget && !root.current?.contains(e.relatedTarget) && setOpen(false)}
      className={`relative ${className ?? ""}`}
    >
      <button
        ref={trigger}
        type="button"
        disabled={disabled}
        title={disabled ? disabledHint : label}
        aria-label={`${label}: ${disabled && disabledHint ? disabledHint : summary}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => {
          setDraft(value);
          setOpen((o) => !o);
        }}
        className="flex w-full min-w-0 items-center gap-1.5 rounded border border-black/15 bg-transparent py-1 pr-2 pl-2 text-left text-sm disabled:opacity-50 dark:border-white/15"
      >
        {icon}
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 opacity-60" aria-hidden="true">
          <path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" />
        </svg>
      </button>

      {open && (
        <div
          id={panelId}
          role="dialog"
          aria-label={label}
          className="absolute left-0 top-full z-50 mt-1 w-72 max-w-[calc(100vw-2rem)] rounded-md border border-black/10 bg-background p-2 shadow-lg dark:border-white/15"
        >
          <div className="mb-1 flex items-center justify-between px-1 text-xs">
            <button type="button" onClick={() => setDraft(options.map((o) => o.value))} className="text-sky-700 hover:underline dark:text-sky-400">
              {strings.selectAll}
            </button>
            <button type="button" onClick={() => setDraft([])} className="text-sky-700 hover:underline dark:text-sky-400">
              {strings.clear}
            </button>
          </div>
          <fieldset className="max-h-64 overflow-y-auto">
            <legend className="sr-only">{label}</legend>
            {options.map((o) => (
              <label key={o.value} className="flex cursor-pointer items-center gap-2 rounded px-1 py-1 text-sm hover:bg-black/5 dark:hover:bg-white/10">
                <input type="checkbox" checked={draft.includes(o.value)} onChange={() => toggle(o.value)} className="size-4 accent-sky-600" />
                {o.dot && <span className={`size-2 shrink-0 rounded-full ${o.dot}`} aria-hidden="true" />}
                <span className="min-w-0 flex-1 truncate font-mono text-xs">{o.label}</span>
                {o.hint && <span className="shrink-0 text-xs opacity-60">{o.hint}</span>}
              </label>
            ))}
          </fieldset>
          <div className="mt-2 flex items-center justify-between border-t border-black/10 px-1 pt-2 text-xs dark:border-white/10">
            <span className="opacity-60">{draft.length === 0 ? strings.all : strings.selected.replace("{n}", String(draft.length))}</span>
            <button type="button" onClick={commit} className="rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90">
              {strings.apply}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
