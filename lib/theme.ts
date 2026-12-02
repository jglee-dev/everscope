// Theme preference lives in localStorage; the resolved theme is <html data-theme="light|dark">.
export const themes = ["system", "light", "dark"] as const;
export type ThemePref = (typeof themes)[number];

const KEY = "theme";

export function readPref(): ThemePref {
  try {
    const v = localStorage.getItem(KEY);
    return v === "light" || v === "dark" ? v : "system";
  } catch {
    return "system";
  }
}

export function applyTheme(pref: ThemePref) {
  const dark = pref === "dark" || (pref === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = dark ? "dark" : "light";
}

export function savePref(pref: ThemePref) {
  try {
    if (pref === "system") localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, pref);
  } catch {}
  applyTheme(pref);
  window.dispatchEvent(new Event("themechange"));
}

export const isDark = () => document.documentElement.dataset.theme === "dark";

// Same logic as readPref + applyTheme, inlined in <head> so the theme is set before first paint.
export const themeScript = `(function(){var p;try{p=localStorage.getItem("${KEY}")}catch(e){}var d=p==="dark"||(p!=="light"&&matchMedia("(prefers-color-scheme: dark)").matches);document.documentElement.dataset.theme=d?"dark":"light"})()`;
