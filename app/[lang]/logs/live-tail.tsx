"use client";

import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/config";
import { toSearch, type LogFilters } from "@/lib/logs";
import LogRow, { LogHeader, type LogRecord, type LogStrings } from "./log-row";
import { fresh, merge, OVERLAP_MS } from "./merge";

const POLL_MS = 2000;
const ANNOUNCE_MS = 15_000; // screen readers hear a count at most this often, not every poll

/**
 * Polls /api/logs with the page's filters and prepends new rows.
 * While the user is scrolled down, new rows wait behind an "N new" button so the page never jumps.
 */
export default function LiveTail({ filters, locale, t }: { filters: LogFilters; locale: Locale; t: LogStrings }) {
  const search = toSearch(filters, { before: undefined });
  const [view, setView] = useState<{ rows: LogRecord[]; held: LogRecord[] } | null>(null);
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);
  const [announcement, setAnnouncement] = useState("");
  const topRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null); // scrolls inside on fit screens; never scrolled otherwise
  // The poll loop reads and writes this; `view` is its rendered copy.
  const store = useRef({ rows: [] as LogRecord[], held: [] as LogRecord[], loaded: false, unannounced: 0, announcedAt: 0 });
  const fmt = (s: string, n: number) => s.replace("{n}", new Intl.NumberFormat(locale).format(n));

  useEffect(() => {
    if (paused) return;
    const s = store.current;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let ctrl: AbortController | undefined;

    async function tick() {
      const c = (ctrl = new AbortController());
      const newest = Math.max(s.rows[0]?.ms ?? 0, s.held[0]?.ms ?? 0);
      try {
        const res = await fetch(`/api/logs?${search}${newest ? `&since=${newest - OVERLAP_MS}` : ""}`, { signal: c.signal });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const incoming = fresh((await res.json()) as LogRecord[], s.rows, s.held);
        const atTop = (topRef.current?.getBoundingClientRect().top ?? 0) >= 0 && (listRef.current?.scrollTop ?? 0) <= 0;
        if (s.loaded && !atTop) {
          s.held = merge(s.held, incoming);
        } else {
          s.rows = merge(s.rows, [...s.held, ...incoming]);
          s.held = [];
        }
        if (s.loaded) s.unannounced += incoming.length;
        if (s.unannounced > 0 && Date.now() - s.announcedAt >= ANNOUNCE_MS) {
          setAnnouncement(fmt(t.announce, s.unannounced));
          s.unannounced = 0;
          s.announcedAt = Date.now();
        }
        s.loaded = true;
        setView({ rows: s.rows, held: s.held });
        setFailed(false);
      } catch {
        if (c.signal.aborted) return;
        setFailed(true);
      }
      timer = setTimeout(tick, POLL_MS);
    }

    const stop = () => {
      clearTimeout(timer);
      ctrl?.abort();
    };
    // A hidden tab stops polling; coming back catches up from the newest row seen.
    const onVisibility = () => {
      stop();
      if (!document.hidden) tick();
    };
    document.addEventListener("visibilitychange", onVisibility);
    if (!document.hidden) tick();
    return () => {
      stop();
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // fmt only depends on locale; t and locale come from the server and are stable.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paused, search]);

  function showHeld() {
    const s = store.current;
    s.rows = merge(s.rows, s.held);
    s.held = [];
    setView({ rows: s.rows, held: [] });
    topRef.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    listRef.current?.scrollTo({ top: 0, behavior: "smooth" });
  }

  const rows = view?.rows ?? [];
  const held = view?.held.length ?? 0;
  const button = "rounded border border-black/15 px-3 py-1 text-sm hover:bg-black/5 dark:border-white/20 dark:hover:bg-white/10";

  return (
    <section className="space-y-3 fit:flex fit:min-h-0 fit:flex-1 fit:flex-col fit:gap-2 fit:space-y-0" aria-label={t.live}>
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <button type="button" onClick={() => setPaused((p) => !p)} aria-pressed={paused} className={button}>
          {paused ? t.resume : t.pause}
        </button>
        <p className="flex items-center gap-2 text-sm opacity-70">
          {!paused && <span className="size-2 animate-pulse rounded-full bg-emerald-500" aria-hidden="true" />}
          {fmt(paused ? t.livePaused : t.liveStatus, rows.length)}
        </p>
        {failed && <p role="status" className="text-sm text-red-700 dark:text-red-400">{t.liveError}</p>}
      </div>
      <p aria-live="polite" className="sr-only">
        {announcement}
      </p>

      <div ref={topRef} className="scroll-mt-20" />
      {held > 0 && (
        <button
          type="button"
          onClick={showHeld}
          className="sticky top-2 z-10 mx-auto block shrink-0 rounded-full bg-foreground px-4 py-1 text-sm font-medium text-background shadow hover:opacity-90"
        >
          {fmt(t.newLogs, held)}
        </button>
      )}
      {rows.length === 0 ? (
        <div className="rounded-lg border border-black/10 p-8 text-center dark:border-white/10">
          <p className="text-sm opacity-60">{t.liveWaiting}</p>
        </div>
      ) : (
        <div ref={listRef} className="rounded-lg border border-black/10 fit:min-h-0 fit:overflow-auto dark:border-white/10">
          <div className="bg-background fit:sticky fit:top-0 fit:z-10">
            <LogHeader t={t} />
          </div>
          <ul aria-label={t.title}>
            {rows.map((log) => (
              <LogRow key={log.id} log={log} filters={filters} locale={locale} t={t} />
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
