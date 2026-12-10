"use client";

import { useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { withWindow, zoomWindow } from "@/lib/time-window";

/**
 * Drag-to-zoom over a server-rendered chart's plot area (this box must match it): dragging horizontally shows the
 * selection and then opens the same page with ?from=&to= for that span. t0/t1: unix s at the left/right edges.
 * Pointer only; keyboard users set the same window with the time window picker (whose Clear also resets the zoom).
 */
export default function ChartZoom({ t0, t1, hint, className, children }: { t0: number; t1: number; hint: string; className: string; children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const box = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ a: number; b: number } | null>(null);
  // Clamped: pointer capture keeps reporting past the plot's edges.
  const x = (e: React.PointerEvent) => {
    const r = box.current!.getBoundingClientRect();
    return Math.min(r.width, Math.max(0, e.clientX - r.left));
  };

  return (
    <div
      ref={box}
      title={hint}
      className={`cursor-crosshair touch-pan-y select-none ${className}`}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        setDrag({ a: x(e), b: x(e) });
      }}
      onPointerMove={(e) => drag && setDrag({ a: drag.a, b: x(e) })}
      onPointerUp={(e) => {
        if (!drag) return;
        setDrag(null);
        const win = zoomWindow(drag.a, x(e), box.current!.clientWidth, t0, t1);
        if (win) router.push(`${pathname}?${withWindow(search, win)}`);
      }}
      onPointerCancel={() => setDrag(null)}
    >
      {children}
      {drag && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 border-x border-sky-500 bg-sky-500/15"
          style={{ left: Math.min(drag.a, drag.b), width: Math.abs(drag.b - drag.a) }}
        />
      )}
    </div>
  );
}
