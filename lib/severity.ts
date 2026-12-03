// OTel log severity: SeverityText differs by SDK ("info", "INFO", "SEVERE"), SeverityNumber (1-24) does not.
export const levels = ["trace", "debug", "info", "warn", "error", "fatal"] as const;
export type Level = (typeof levels)[number];

/** Lowest SeverityNumber of each level (spec ranges: TRACE 1-4, DEBUG 5-8, INFO 9-12, WARN 13-16, ERROR 17-20, FATAL 21-24). */
export const minSeverity: Record<Level, number> = { trace: 1, debug: 5, info: 9, warn: 13, error: 17, fatal: 21 };

export function levelOf(severityNumber: number): Level {
  if (severityNumber <= 0) return "info"; // unspecified
  return levels[Math.min(5, Math.floor((severityNumber - 1) / 4))];
}

export const isLevel = (v: string): v is Level => (levels as readonly string[]).includes(v);

/** Badge classes per level (light + dark). Color is never the only signal: always render the level text too. */
export const levelClass: Record<Level, string> = {
  trace: "bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400",
  debug: "bg-zinc-100 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300",
  info: "bg-sky-100 text-sky-800 dark:bg-sky-950 dark:text-sky-300",
  warn: "bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300",
  error: "bg-red-100 text-red-800 dark:bg-red-950 dark:text-red-300",
  fatal: "bg-red-700 text-white dark:bg-red-600",
};
