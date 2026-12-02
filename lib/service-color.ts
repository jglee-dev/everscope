// One colour per service name, shared by every dashboard panel (canvas hex + SVG stroke class).
// No reds, so errors stay unambiguous. Class strings are literal so Tailwind picks them up.
const PALETTE = [
  { light: "#2563eb", dark: "#60a5fa", stroke: "stroke-blue-600 dark:stroke-blue-400" },
  { light: "#d97706", dark: "#fbbf24", stroke: "stroke-amber-600 dark:stroke-amber-400" },
  { light: "#059669", dark: "#34d399", stroke: "stroke-emerald-600 dark:stroke-emerald-400" },
  { light: "#7c3aed", dark: "#a78bfa", stroke: "stroke-violet-600 dark:stroke-violet-400" },
  { light: "#0891b2", dark: "#22d3ee", stroke: "stroke-cyan-600 dark:stroke-cyan-400" },
  { light: "#c026d3", dark: "#e879f9", stroke: "stroke-fuchsia-600 dark:stroke-fuchsia-400" },
  { light: "#65a30d", dark: "#a3e635", stroke: "stroke-lime-600 dark:stroke-lime-400" },
  { light: "#57534e", dark: "#d6d3d1", stroke: "stroke-stone-600 dark:stroke-stone-300" },
];

// shortcut: FNV-1a hash into 8 colours, so two services can collide; assign explicitly if that bites.
export function serviceColor(name: string) {
  let h = 2166136261;
  for (let i = 0; i < name.length; i++) h = Math.imul(h ^ name.charCodeAt(i), 16777619) >>> 0;
  return PALETTE[h % PALETTE.length];
}
