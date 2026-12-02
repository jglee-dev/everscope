"use client";

import { useEffect, useLayoutEffect, useSyncExternalStore } from "react";
import { applyTheme, readPref, savePref, themes, type ThemePref } from "@/lib/theme";

type Props = { label: string; names: Record<ThemePref, string> };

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

  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="sr-only">{label}</span>
      <select
        value={pref}
        onChange={(e) => savePref(e.target.value as ThemePref)}
        className="rounded border border-black/15 dark:border-white/15 bg-transparent px-2 py-1"
      >
        {themes.map((t) => (
          <option key={t} value={t}>
            {names[t]}
          </option>
        ))}
      </select>
    </label>
  );
}
