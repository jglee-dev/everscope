"use client";

import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { MonitorIcon, MoonIcon, SunIcon } from "@/components/icons";
import { applyTheme, readPref, savePref, themes, type ThemePref } from "@/lib/theme";

type Props = { label: string; names: Record<ThemePref, string> };

const icons = { system: MonitorIcon, light: SunIcon, dark: MoonIcon };

const subscribe = (cb: () => void) => {
  window.addEventListener("themechange", cb);
  window.addEventListener("storage", cb); // other tabs
  return () => {
    window.removeEventListener("themechange", cb);
    window.removeEventListener("storage", cb);
  };
};

export default function ThemeSwitcher({ label, names }: Props) {
  // Server snapshot is "system" so hydration matches; the real value is read right after.
  const pref = useSyncExternalStore(subscribe, readPref, () => "system" as const);

  // React's dev remount resets <html> attributes set by the inline script; re-apply before paint.
  // Read storage, not `pref`: during hydration `pref` is still the server snapshot "system".
  useLayoutEffect(() => applyTheme(readPref()), [pref]);

  // Follow OS changes while on "system".
  useEffect(() => {
    if (pref !== "system") return;
    const mq = matchMedia("(prefers-color-scheme: dark)");
    const onChange = () => applyTheme("system");
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, [pref]);

  const Icon = icons[pref];
  return (
    <label className="flex items-center gap-1.5 text-sm" title={label}>
      <span className="sr-only text-black/60 md:not-sr-only dark:text-white/60">{label}</span>
      <span className="relative flex items-center">
        <select
          value={pref}
          onChange={(e) => savePref(e.target.value as ThemePref)}
          aria-label={label}
          className="rounded border border-black/15 dark:border-white/15 bg-transparent py-1 pr-2 pl-7"
        >
          {themes.map((t) => (
            <option key={t} value={t}>
              {names[t]}
            </option>
          ))}
        </select>
        <Icon className="pointer-events-none absolute left-2 size-4 text-black/60 dark:text-white/60" />
      </span>
    </label>
  );
}
