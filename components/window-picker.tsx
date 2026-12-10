"use client";

import Link from "next/link";
import { useRef, useState, useSyncExternalStore } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { MIN_WINDOW, withWindow, type TimeWindow, type WindowLimits } from "@/lib/time-window";
import type { Dictionary } from "@/i18n/dictionary";

// Time zone: the label and the datetime-local inputs use the browser's local time; the URL carries unix seconds (UTC),
// converted here. The server does not know the browser's zone, so both are filled in after hydration.
const noop = () => () => {};

const pad = (n: number) => String(n).padStart(2, "0");
/** datetime-local value (browser local time) for a unix second. */
const local = (s: number) => {
  const d = new Date(s * 1000);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

/**
 * The page's time window ("12/09 14:00 – 14:30") with a form for an absolute ?from=&to=; Clear goes back to ?range=.
 * Sits next to the page's range buttons. Opens by itself when the link's window was not usable here, to say so.
 */
export default function WindowPicker({ w, limits, locale, t }: { w: TimeWindow; limits: WindowLimits; locale: string; t: Dictionary["time"] }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [error, setError] = useState<"" | "invalid" | "limit">("");
  const box = useRef<HTMLDetailsElement>(null);
  const client = useSyncExternalStore(noop, () => true, () => false);
  const fmt = new Intl.DateTimeFormat(locale, { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const clock = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const sameDay = new Date(w.from * 1000).toDateString() === new Date(w.to * 1000).toDateString();
  const label = `${fmt.format(w.from * 1000)} – ${(sameDay ? clock : fmt).format(w.to * 1000)}`;
  // Remount the popover (closed; its inputs are uncontrolled) on hydration and on a new window, including Clear and the
  // range buttons; not on a relative refresh while typing.
  const reset = `${client}-${w.seconds}-${w.absolute ? w.from : ""}`;
  const go = (q: string) => (q ? `${pathname}?${q}` : pathname);
  const span = (s: number) => (s >= 7 * 86400 ? t.days.replace("{n}", String(s / 86400)) : t.hours.replace("{n}", String(s / 3600)));
  const limit = t.limit.replace("{max}", span(limits.max)).replace("{oldest}", span(limits.oldest));
  const field = "rounded border border-black/15 bg-background px-2 py-1 dark:border-white/20";

  const apply = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    // datetime-local values have no zone: Date parses them as browser local time.
    const [from, to] = ["from", "to"].map((k) => Math.floor(new Date(String(f.get(k))).getTime() / 1000));
    if (!(to > from)) return setError("invalid");
    // Checked here too so what was typed stays; the server would fall back to the range.
    if (to - from < MIN_WINDOW || to - from > limits.max || from < w.now - limits.oldest) return setError("limit");
    setError("");
    box.current!.open = false;
    router.push(go(withWindow(search, { from, to })));
  };

  return (
    <details key={reset} ref={box} open={w.ignored || undefined} className="relative text-sm">
      <summary
        title={t.window}
        className={`flex cursor-pointer list-none items-center gap-1 rounded-md border px-2.5 py-1 tabular-nums whitespace-nowrap [&::-webkit-details-marker]:hidden ${
          w.absolute ? "border-sky-400 bg-sky-50 font-medium dark:border-sky-600 dark:bg-sky-950/40" : "border-black/10 opacity-80 hover:opacity-100 dark:border-white/10"
        } ${w.ignored ? "text-amber-700 dark:text-amber-400" : ""}`}
      >
        {w.ignored && <span aria-hidden="true">⚠</span>}
        {w.ignored && <span className="sr-only">{t.ignored}</span>}
        {client && <span className="sr-only">{t.window}: </span>}
        <span>{client ? label : t.window}</span>
      </summary>
      <form onSubmit={apply} className="absolute right-0 z-20 mt-1 flex w-max flex-col gap-2 rounded-lg border border-black/10 bg-background p-3 text-xs shadow-lg dark:border-white/15">
        {w.ignored && <p role="status" className="max-w-64 text-amber-700 dark:text-amber-400">{t.ignored}</p>}
        {(["from", "to"] as const).map((k) => (
          <label key={k} className="flex items-center justify-between gap-2">
            <span className="opacity-70">{t[k]}</span>
            <input type="datetime-local" name={k} required min={client ? local(w.now - limits.oldest) : undefined} defaultValue={client ? local(w[k]) : ""} className={field} />
          </label>
        ))}
        <p className="opacity-60">{t.localTime}</p>
        <p role={error === "limit" ? "alert" : undefined} className={error === "limit" ? "text-red-600 dark:text-red-400" : "opacity-60"}>{limit}</p>
        {error === "invalid" && <p role="alert" className="text-red-600 dark:text-red-400">{t.invalid}</p>}
        <div className="flex items-center justify-end gap-3">
          {w.absolute && (
            <Link href={go(withWindow(search))} title={t.clearTitle} className="opacity-70 hover:opacity-100">
              {t.clear}
            </Link>
          )}
          <button type="submit" className="rounded bg-foreground px-3 py-1 font-medium text-background hover:opacity-90">
            {t.apply}
          </button>
        </div>
      </form>
    </details>
  );
}
