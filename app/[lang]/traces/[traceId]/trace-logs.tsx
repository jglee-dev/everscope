"use client";

import { useState } from "react";
import Link from "next/link";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";
import { levelClass, levelOf } from "@/lib/severity";
import type { TraceLog } from "./tree";

type Props = {
  logs: TraceLog[];
  logLimit: number;
  startMs: number;
  spanNames: Map<string, string>;
  selectedId: string | null;
  onSelect: (spanId: string) => void;
  logsHref: string;
  t: Dictionary["trace"];
  locale: Locale;
};

/** Logs of one trace, rendered under the waterfall and sharing its span selection. */
export default function TraceLogs({
  logs,
  logLimit,
  startMs,
  spanNames,
  selectedId,
  onSelect,
  logsHref,
  t,
  locale,
}: Props) {
  const [onlySelected, setOnlySelected] = useState(false);
  const shown = onlySelected && selectedId ? logs.filter((l) => l.SpanId === selectedId) : logs;
  const offset = new Intl.NumberFormat(locale, {
    style: "unit",
    unit: "millisecond",
    minimumFractionDigits: 1,
    maximumFractionDigits: 1,
    signDisplay: "always",
  });

  return (
    <section className="rounded-lg border border-black/10 dark:border-white/10 min-w-0">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 px-3 py-2 text-sm border-b border-black/10 dark:border-white/10">
        <h2 className="font-medium">
          {t.logs}{" "}
          <span className="opacity-60 tabular-nums">({new Intl.NumberFormat(locale).format(logs.length)})</span>
        </h2>
        <label className={`inline-flex items-center gap-1.5 text-xs ${selectedId ? "" : "opacity-50"}`}>
          <input
            type="checkbox"
            checked={onlySelected}
            disabled={!selectedId}
            onChange={(e) => setOnlySelected(e.target.checked)}
          />
          {t.onlySelectedSpan}
        </label>
        <Link href={logsHref} className="ml-auto text-xs text-sky-600 dark:text-sky-400 hover:underline">
          {t.openInLogExplorer}
        </Link>
      </div>
      {shown.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm opacity-60">{t.noLogs}</p>
      ) : (
        <ul className="text-xs">
          {shown.map((l, i) => {
            const level = levelOf(l.SeverityNumber);
            const span = spanNames.get(l.SpanId);
            return (
              <li
                key={i}
                className={`grid grid-cols-[5.5rem_3.5rem_minmax(0,1fr)_minmax(0,1fr)] xl:grid-cols-[5.5rem_3.5rem_minmax(0,7rem)_minmax(0,10rem)_minmax(0,1fr)] items-start gap-2 px-3 py-1 border-t border-black/5 dark:border-white/5 first:border-t-0 ${
                  selectedId && l.SpanId === selectedId ? "bg-sky-500/10" : ""
                }`}
              >
                <span className="tabular-nums text-right opacity-70">{offset.format(l.ms - startMs)}</span>
                <span className={`rounded px-1 text-center font-medium ${levelClass[level]}`}>{t.levels[level]}</span>
                <span className="min-w-0" title={l.Instance ? `${l.ServiceName} (${l.Instance})` : l.ServiceName}>
                  <span className="block truncate">{l.ServiceName}</span>
                  {l.Instance && <span className="block truncate font-mono text-[10px] opacity-60">{l.Instance}</span>}
                </span>
                {span ? (
                  <button
                    type="button"
                    onClick={() => onSelect(l.SpanId)}
                    title={`${t.selectLogSpan}: ${span}`}
                    className="truncate text-left text-sky-600 dark:text-sky-400 hover:underline"
                  >
                    {span}
                  </button>
                ) : (
                  <span className="opacity-50">—</span>
                )}
                <span className="col-span-full xl:col-span-1 font-mono whitespace-pre-wrap break-all max-h-40 overflow-auto">
                  {l.Body}
                </span>
              </li>
            );
          })}
        </ul>
      )}
      {logs.length >= logLimit && (
        <p className="px-3 py-2 text-xs opacity-60 border-t border-black/10 dark:border-white/10">
          {t.logsTruncated.replace("{n}", new Intl.NumberFormat(locale).format(logLimit))}
        </p>
      )}
    </section>
  );
}
