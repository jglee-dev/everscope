"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/config";
import { isDark } from "@/lib/theme";
import type { Dictionary } from "@/i18n/dictionary";
import { serviceColor } from "@/lib/service-color";
import XViewSheet, { type Point } from "./xview-sheet";

// service omitted = all services (dashboard).
export type XViewProps = {
  service?: string;
  /** Instance group (empty/omitted = all instances of the service). */
  instances?: string[];
  locale: Locale;
  t: Dictionary["xview"];
  height?: number;
  /** Replaces the section's default border/padding classes (e.g. to make it a flex column that fills a grid cell). */
  className?: string;
  /** When set, the canvas fills a box with these classes (which must give it a height) instead of using `height`. */
  canvasBoxClassName?: string;
};

type Range = { t0: number; t1: number; d0: number; d1: number };
type Drag = { x0: number; y0: number; x1: number; y1: number };

const WINDOW_MS = 5 * 60_000;
const POLL_MS = 2000;
// Spans are stored by start time but arrive after they finish (plus exporter batching), so re-ask recent history.
const OVERLAP_MS = 30_000;
const PAD = { left: 56, right: 12, top: 12, bottom: 24 };

const LIGHT = { grid: "#e4e4e7", axis: "#71717a", dot: "rgba(37,99,235,0.65)", err: "#dc2626", sel: "rgba(37,99,235,0.12)" };
const DARK = { grid: "#27272a", axis: "#a1a1aa", dot: "rgba(96,165,250,0.7)", err: "#f87171", sel: "rgba(96,165,250,0.18)" };

// The 8 distinct palette colours, picked by legend position so instances of one service never share a colour.
const INSTANCE_COLORS = [...new Map(Array.from({ length: 64 }, (_, i) => serviceColor(String(i))).map((c) => [c.light, c])).values()];

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(v[k]));

// Smallest 1/2/5 x 10^n at or above v.
function niceMax(v: number) {
  const p = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 5, 10].map((m) => m * p).find((n) => n >= v)!;
}

// Plot coordinates <-> data. y max is set from the 98th percentile so a few outliers don't flatten everything.
function scales(w: number, h: number, now: number, yMax: number) {
  const pw = w - PAD.left - PAD.right;
  const ph = h - PAD.top - PAD.bottom;
  return {
    x: (ts: number) => PAD.left + ((ts - (now - WINDOW_MS)) / WINDOW_MS) * pw,
    y: (d: number) => PAD.top + ph - (Math.min(d, yMax) / yMax) * ph,
    ts: (x: number) => now - WINDOW_MS + ((x - PAD.left) / pw) * WINDOW_MS,
    d: (y: number) => ((PAD.top + ph - y) / ph) * yMax,
  };
}

const SECTION = "rounded-lg border border-zinc-200 p-4 dark:border-zinc-800";

export default function XView({ service, instances = [], locale, t, height = 288, className = SECTION, canvasBoxClassName }: XViewProps) {
  const all = service === undefined;
  // Legend toggles colour by service (all services) or by instance (one service, a group or all of its instances).
  const legend = all || instances.length !== 1;
  // Joined so a new array with the same members doesn't refetch.
  const group = instances.join("\n");
  const keyOf = (p: Point) => (all ? p.service : p.instance);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const points = useRef<Point[]>([]);
  const lastTs = useRef(0);
  const yMax = useRef(1000);
  const drag = useRef<Drag | null>(null);
  // Where focus goes back to when the selection sheet closes (the list button or the canvas).
  const opener = useRef<HTMLElement | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [selected, setSelected] = useState<Point[]>([]);
  const [stats, setStats] = useState({ points: 0, errors: 0 });
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);
  // Legend entries. Services: sorted, colour from serviceColor(name). Instances: first-seen order, colour by position (stable as new ones appear).
  const [keys, setKeys] = useState<string[]>([]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const colorOf = useCallback(
    (key: string) => (all ? serviceColor(key) : INSTANCE_COLORS[Math.max(0, keys.indexOf(key)) % INSTANCE_COLORS.length]),
    [all, keys],
  );

  // Reset selection when navigating to another service/instance group (component instance may be reused).
  const scope = `${service ?? ""}\n\n${group}`;
  const [shownScope, setShownScope] = useState(scope);
  if (shownScope !== scope) {
    setShownScope(scope);
    setRange(null);
    setSelected([]);
    setKeys([]);
    setHidden(new Set());
  }
  useEffect(() => {
    points.current = [];
    lastTs.current = 0;
  }, [service, group]);

  // Polling: fetch only what's new (with overlap), dedupe by span id, drop what left the window.
  useEffect(() => {
    if (paused) return;
    let alive = true;
    const tick = async () => {
      const now = Date.now();
      const since = Math.max(now - WINDOW_MS, lastTs.current - OVERLAP_MS);
      try {
        const qs = new URLSearchParams({ since: String(since) });
        if (service) qs.set("service", service);
        if (service) for (const i of group ? group.split("\n") : []) qs.append("instance", i);
        const res = await fetch(`/api/xview?${qs}`, { cache: "no-store" });
        if (!res.ok) throw new Error(String(res.status));
        const fresh = (await res.json()) as Point[];
        if (!alive) return;
        const seen = new Set(points.current.map((p) => p.spanId));
        const merged = points.current.concat(fresh.filter((p) => !seen.has(p.spanId))).filter((p) => p.ts >= now - WINDOW_MS);
        points.current = merged;
        for (const p of fresh) lastTs.current = Math.max(lastTs.current, p.ts);
        const sorted = merged.map((p) => p.durationMs).sort((a, b) => a - b);
        yMax.current = niceMax(Math.max(10, (sorted[Math.floor(sorted.length * 0.98)] ?? 0) * 1.1));
        setStats({ points: merged.length, errors: merged.filter((p) => p.error).length });
        setKeys((prev) => {
          const added = [...new Set(fresh.map((p) => (all ? p.service : p.instance)))].filter((n) => !prev.includes(n)).sort();
          return !added.length ? prev : all ? prev.concat(added).sort() : prev.concat(added);
        });
        setFailed(false);
      } catch {
        if (alive) setFailed(true);
      }
    };
    tick();
    const id = setInterval(tick, POLL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [service, group, all, paused]);

  // Draw every frame so the time axis scrolls smoothly.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const timeFmt = new Intl.DateTimeFormat(locale, { hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" });
    const numFmt = new Intl.NumberFormat(locale);
    const ro = new ResizeObserver(() => {
      const dpr = window.devicePixelRatio || 1;
      canvas.width = Math.round(canvas.clientWidth * dpr);
      canvas.height = Math.round(canvas.clientHeight * dpr);
    });
    ro.observe(canvas);

    let raf = 0;
    const frame = () => {
      raf = requestAnimationFrame(frame);
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return;
      const dpr = canvas.width / w;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const dark = isDark();
      const c = dark ? DARK : LIGHT;
      const now = Date.now();
      const s = scales(w, h, now, yMax.current);
      const bottom = h - PAD.bottom;

      ctx.font = "11px system-ui, sans-serif";
      ctx.lineWidth = 1;
      ctx.strokeStyle = c.grid;
      ctx.fillStyle = c.axis;
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";
      for (let i = 0; i <= 4; i++) {
        const v = (yMax.current * i) / 4;
        const y = Math.round(s.y(v)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(PAD.left, y);
        ctx.lineTo(w - PAD.right, y);
        ctx.stroke();
        ctx.fillText(`${numFmt.format(v)} ${t.unitMs}`, PAD.left - 6, y);
      }
      ctx.textAlign = "center";
      ctx.textBaseline = "top";
      // At least ~70px per tick so labels never touch; the last label is kept inside the canvas.
      const pxPerMin = (w - PAD.left - PAD.right) / (WINDOW_MS / 60_000);
      const step = ([1, 2, 5].find((m) => m * pxPerMin >= 70) ?? 5) * 60_000;
      for (let ts = Math.ceil((now - WINDOW_MS) / step) * step; ts <= now; ts += step) {
        const x = Math.round(s.x(ts)) + 0.5;
        ctx.beginPath();
        ctx.moveTo(x, PAD.top);
        ctx.lineTo(x, bottom);
        ctx.stroke();
        const label = timeFmt.format(ts);
        ctx.fillText(label, Math.min(x, w - ctx.measureText(label).width / 2), bottom + 6);
      }

      ctx.save();
      ctx.beginPath();
      ctx.rect(PAD.left, 0, w - PAD.left - PAD.right, h);
      ctx.clip();
      if (range) {
        const x0 = s.x(range.t0);
        const y0 = s.y(range.d1);
        ctx.fillStyle = c.sel;
        ctx.fillRect(x0, y0, s.x(range.t1) - x0, s.y(range.d0) - y0);
      }
      // Normal first, errors on top so they are never hidden.
      ctx.globalAlpha = legend ? 0.75 : 1;
      for (const err of [false, true]) {
        for (const p of points.current) {
          const key = all ? p.service : p.instance;
          if (p.error !== err || hidden.has(key)) continue;
          ctx.fillStyle = err ? c.err : legend ? colorOf(key)[dark ? "dark" : "light"] : c.dot;
          ctx.fillRect(s.x(p.ts) - 1.5, s.y(p.durationMs) - 1.5, 3, 3);
        }
        ctx.globalAlpha = 1;
      }
      const d = drag.current;
      if (d) {
        ctx.fillStyle = c.sel;
        ctx.strokeStyle = c.axis;
        ctx.fillRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
        ctx.strokeRect(d.x0, d.y0, d.x1 - d.x0, d.y1 - d.y0);
      }
      ctx.restore();
    };
    frame();
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [range, locale, t.unitMs, all, legend, hidden, colorOf]);

  const select = (r: Range, from: HTMLElement) => {
    opener.current = from;
    setRange(r);
    setSelected(
      points.current
        .filter((p) => !hidden.has(keyOf(p)) && p.ts >= r.t0 && p.ts <= r.t1 && p.durationMs >= r.d0 && p.durationMs <= r.d1)
        .sort((a, b) => b.durationMs - a.durationMs),
    );
  };
  // Keyboard/non-pointer alternative to dragging: select the whole window.
  const selectAll = (e: React.MouseEvent<HTMLButtonElement>) => {
    const now = Date.now();
    select({ t0: now - WINDOW_MS, t1: now, d0: 0, d1: Infinity }, e.currentTarget);
  };
  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    e.currentTarget.setPointerCapture(e.pointerId);
    const { offsetX: x, offsetY: y } = e.nativeEvent;
    drag.current = { x0: x, y0: y, x1: x, y1: y };
  };
  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (drag.current) drag.current = { ...drag.current, x1: e.nativeEvent.offsetX, y1: e.nativeEvent.offsetY };
  };
  const onPointerUp = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = drag.current;
    drag.current = null;
    if (!d || (Math.abs(d.x1 - d.x0) < 4 && Math.abs(d.y1 - d.y0) < 4)) return;
    const c = e.currentTarget;
    const s = scales(c.clientWidth, c.clientHeight, Date.now(), yMax.current);
    const top = Math.min(d.y0, d.y1);
    const r: Range = {
      t0: s.ts(Math.min(d.x0, d.x1)),
      t1: s.ts(Math.max(d.x0, d.x1)),
      d0: Math.max(0, s.d(Math.max(d.y0, d.y1))),
      // Outliers are drawn pinned to the top edge, so a box touching it takes everything above.
      d1: top <= PAD.top ? Infinity : s.d(top),
    };
    select(r, c);
  };

  const numFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const summary = fill(t.summary, { points: numFmt.format(stats.points), errors: numFmt.format(stats.errors) });

  const canvas = (cls: string, h?: number) => (
    <canvas
      ref={canvasRef}
      role="img"
      tabIndex={-1}
      aria-label={fill(t.ariaLabel, { service: service ?? t.allServices, points: stats.points, errors: stats.errors })}
      style={h === undefined ? undefined : { height: h }}
      className={`w-full cursor-crosshair touch-none select-none ${cls}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={() => (drag.current = null)}
    />
  );

  // Filling a cell (dashboard), the header is tighter so it stays on one row next to the legend.
  const button = `rounded border border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800 ${canvasBoxClassName ? "px-2 py-0.5 text-xs" : "px-3 py-1"}`;

  return (
    <section className={className}>
      <div className={`flex flex-wrap items-center gap-x-4 text-sm ${canvasBoxClassName ? "mb-1 gap-y-1" : "mb-2 gap-y-2"}`}>
        <h2 className="text-base font-semibold">{t.title}</h2>
        {/* Compact (dashboard): the window label yields its row space below 90rem so the buttons don't wrap. */}
        <span className={`text-zinc-500 dark:text-zinc-400 ${canvasBoxClassName ? "sr-only min-[90rem]:not-sr-only" : ""}`}>{t.window}</span>
        <span>{summary}</span>
        {/* Compact: many instances would wrap the legend past a fixed-height cell, so it scrolls instead. */}
        <span className={`flex flex-wrap items-center gap-3 text-zinc-500 dark:text-zinc-400 ${canvasBoxClassName ? "max-h-10 overflow-y-auto" : ""}`}>
          {legend ? (
            keys.map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={!hidden.has(name)}
                title={fill(t.toggleService, { service: name || t.unknownInstance })}
                onClick={() =>
                  setHidden((h) => {
                    const next = new Set(h);
                    if (!next.delete(name)) next.add(name);
                    return next;
                  })
                }
                className="flex items-center gap-1 aria-[pressed=false]:line-through aria-[pressed=false]:opacity-50"
              >
                <span
                  className="inline-block size-2 bg-(--c) dark:bg-(--cd)"
                  style={{ "--c": colorOf(name).light, "--cd": colorOf(name).dark } as React.CSSProperties}
                  aria-hidden
                />
                {name || t.unknownInstance}
              </button>
            ))
          ) : (
            <span className="flex items-center gap-1">
              <span className="inline-block size-2 bg-blue-600 dark:bg-blue-400" aria-hidden />
              {t.normal}
            </span>
          )}
          <span className="flex items-center gap-1">
            <span className="inline-block size-2 bg-red-600 dark:bg-red-400" aria-hidden />
            {t.error}
          </span>
        </span>
        <button
          type="button"
          onClick={selectAll}
          className={`ml-auto ${button}`}
        >
          {t.selectAll}
        </button>
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          aria-pressed={paused}
          className={button}
        >
          {paused ? t.resume : t.pause}
        </button>
      </div>
      {failed && (
        <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">
          {t.loadError}
        </p>
      )}
      {canvasBoxClassName ? <div className={`relative ${canvasBoxClassName}`}>{canvas("absolute inset-0 h-full")}</div> : canvas("", height)}
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        {paused ? `${t.paused} · ` : ""}
        {t.hint}
      </p>

      {range && (
        <XViewSheet
          points={selected}
          locale={locale}
          t={t}
          onClosed={() => {
            setRange(null);
            setSelected([]);
            opener.current?.focus({ preventScroll: true });
          }}
        />
      )}
    </section>
  );
}
