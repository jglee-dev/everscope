"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { serviceColor } from "@/lib/service-color";

// service omitted = all services (dashboard).
export type XViewProps = { service?: string; locale: Locale; t: Dictionary["xview"]; height?: number };

type Point = { service: string; traceId: string; spanId: string; name: string; ts: number; durationMs: number; error: boolean };
type Range = { t0: number; t1: number; d0: number; d1: number };
type Drag = { x0: number; y0: number; x1: number; y1: number };

const WINDOW_MS = 5 * 60_000;
const POLL_MS = 2000;
// Spans are stored by start time but arrive after they finish (plus exporter batching), so re-ask recent history.
const OVERLAP_MS = 30_000;
const MAX_ROWS = 200;
const PAD = { left: 56, right: 12, top: 12, bottom: 24 };

const LIGHT = { grid: "#e4e4e7", axis: "#71717a", dot: "rgba(37,99,235,0.65)", err: "#dc2626", sel: "rgba(37,99,235,0.12)" };
const DARK = { grid: "#27272a", axis: "#a1a1aa", dot: "rgba(96,165,250,0.7)", err: "#f87171", sel: "rgba(96,165,250,0.18)" };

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

export default function XView({ service, locale, t, height = 288 }: XViewProps) {
  const all = service === undefined;
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const points = useRef<Point[]>([]);
  const lastTs = useRef(0);
  const yMax = useRef(1000);
  const drag = useRef<Drag | null>(null);
  const [range, setRange] = useState<Range | null>(null);
  const [selected, setSelected] = useState<Point[]>([]);
  const [stats, setStats] = useState({ points: 0, errors: 0 });
  const [paused, setPaused] = useState(false);
  const [failed, setFailed] = useState(false);
  const [services, setServices] = useState<string[]>([]); // sorted by name; colour comes from serviceColor(name)
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());

  // Reset selection when navigating to another service (component instance may be reused).
  const [shownService, setShownService] = useState(service);
  if (shownService !== service) {
    setShownService(service);
    setRange(null);
    setSelected([]);
    setServices([]);
    setHidden(new Set());
  }
  useEffect(() => {
    points.current = [];
    lastTs.current = 0;
  }, [service]);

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
        setServices((prev) => {
          const added = [...new Set(fresh.map((p) => p.service))].filter((n) => !prev.includes(n));
          return added.length ? prev.concat(added).sort() : prev;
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
  }, [service, paused]);

  // Draw every frame so the time axis scrolls smoothly.
  useEffect(() => {
    const canvas = canvasRef.current!;
    const ctx = canvas.getContext("2d")!;
    const dark = matchMedia("(prefers-color-scheme: dark)");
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
      const c = dark.matches ? DARK : LIGHT;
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
      ctx.globalAlpha = all ? 0.75 : 1;
      for (const err of [false, true]) {
        for (const p of points.current) {
          if (p.error !== err || hidden.has(p.service)) continue;
          ctx.fillStyle = err ? c.err : all ? serviceColor(p.service)[dark.matches ? "dark" : "light"] : c.dot;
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
  }, [range, locale, t.unitMs, all, hidden]);

  const select = (r: Range) => {
    setRange(r);
    setSelected(
      points.current
        .filter((p) => !hidden.has(p.service) && p.ts >= r.t0 && p.ts <= r.t1 && p.durationMs >= r.d0 && p.durationMs <= r.d1)
        .sort((a, b) => b.durationMs - a.durationMs),
    );
  };
  // Keyboard/non-pointer alternative to dragging: select the whole window.
  const selectAll = () => {
    const now = Date.now();
    select({ t0: now - WINDOW_MS, t1: now, d0: 0, d1: Infinity });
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
    select(r);
  };

  const numFmt = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  const timeFmt = new Intl.DateTimeFormat(locale, { dateStyle: "short", timeStyle: "medium" });
  const summary = fill(t.summary, { points: numFmt.format(stats.points), errors: numFmt.format(stats.errors) });

  return (
    <section className="rounded-lg border border-zinc-200 p-4 dark:border-zinc-800">
      <div className="mb-2 flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
        <h2 className="text-base font-semibold">{t.title}</h2>
        <span className="text-zinc-500 dark:text-zinc-400">{t.window}</span>
        <span>{summary}</span>
        <span className="flex flex-wrap items-center gap-3 text-zinc-500 dark:text-zinc-400">
          {all ? (
            services.map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={!hidden.has(name)}
                title={fill(t.toggleService, { service: name })}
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
                  style={{ "--c": serviceColor(name).light, "--cd": serviceColor(name).dark } as React.CSSProperties}
                  aria-hidden
                />
                {name}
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
          className="ml-auto rounded border border-zinc-300 px-3 py-1 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          {t.selectAll}
        </button>
        <button
          type="button"
          onClick={() => setPaused((p) => !p)}
          aria-pressed={paused}
          className="rounded border border-zinc-300 px-3 py-1 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
        >
          {paused ? t.resume : t.pause}
        </button>
      </div>
      {failed && (
        <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">
          {t.loadError}
        </p>
      )}
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={fill(t.ariaLabel, { service: service ?? t.allServices, points: stats.points, errors: stats.errors })}
        style={{ height }}
        className="w-full cursor-crosshair touch-none select-none"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => (drag.current = null)}
      />
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
        {paused ? `${t.paused} · ` : ""}
        {t.hint}
      </p>

      {range && (
        <div className="mt-4">
          <div className="mb-2 flex flex-wrap items-center gap-3 text-sm">
            <span className="font-medium">{fill(t.selected, { count: numFmt.format(selected.length) })}</span>
            {selected.length > MAX_ROWS && (
              <span className="text-zinc-500 dark:text-zinc-400">
                {fill(t.capped, { shown: MAX_ROWS, count: numFmt.format(selected.length) })}
              </span>
            )}
            <button
              type="button"
              onClick={() => {
                setRange(null);
                setSelected([]);
              }}
              className="ml-auto rounded border border-zinc-300 px-3 py-1 hover:bg-zinc-100 dark:border-zinc-700 dark:hover:bg-zinc-800"
            >
              {t.clear}
            </button>
          </div>
          {selected.length === 0 ? (
            <p className="text-sm text-zinc-500 dark:text-zinc-400">{t.none}</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left text-sm">
                <thead className="border-b border-zinc-200 text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  <tr>
                    <th className="py-1 pr-4 font-medium">{t.colTime}</th>
                    {all && <th className="py-1 pr-4 font-medium">{t.colService}</th>}
                    <th className="py-1 pr-4 font-medium">{t.colName}</th>
                    <th className="py-1 pr-4 text-right font-medium">{t.colDuration}</th>
                    <th className="py-1 font-medium">{t.colStatus}</th>
                  </tr>
                </thead>
                <tbody>
                  {selected.slice(0, MAX_ROWS).map((p) => (
                    <tr key={p.spanId} className="border-b border-zinc-100 dark:border-zinc-900">
                      <td className="py-1 pr-4 whitespace-nowrap tabular-nums">{timeFmt.format(p.ts)}</td>
                      {all && (
                        <td className="py-1 pr-4 whitespace-nowrap">
                          <Link
                            href={`/${locale}/services/${encodeURIComponent(p.service)}`}
                            className="text-blue-600 hover:underline dark:text-blue-400"
                          >
                            {p.service}
                          </Link>
                        </td>
                      )}
                      <td className="py-1 pr-4">
                        <Link href={`/${locale}/traces/${p.traceId}`} className="text-blue-600 hover:underline dark:text-blue-400">
                          {p.name}
                        </Link>
                      </td>
                      <td className="py-1 pr-4 text-right whitespace-nowrap tabular-nums">
                        {numFmt.format(p.durationMs)} {t.unitMs}
                      </td>
                      <td className={`py-1 ${p.error ? "text-red-600 dark:text-red-400" : ""}`}>
                        {p.error ? t.statusError : t.statusOk}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}
