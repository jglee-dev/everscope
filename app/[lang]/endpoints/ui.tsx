// Pieces shared by the endpoint list and detail pages (Server Components); table styles come from the calls pages.
import Link from "next/link";
import { ENDPOINT_RANGES, endpointSearch, type EndpointParams, type EndpointRange } from "@/lib/endpoints";
import type { Dictionary } from "@/i18n/dictionary";

export { chip, errText, tableBox, td, th } from "../calls/ui";
export type T = Dictionary["endpoints"];

/** base = the page path; every link keeps the other params. */
export function RangeNav({ p, base, t }: { p: EndpointParams; base: string; t: T }) {
  return (
    <nav aria-label={t.range} className="flex rounded-md border border-black/10 text-sm dark:border-white/10">
      {(Object.keys(ENDPOINT_RANGES) as EndpointRange[]).map((r) => (
        <Link
          key={r}
          href={`${base}${endpointSearch(p, { range: r })}`}
          aria-current={r === p.range ? "page" : undefined}
          className={`px-3 py-1 ${r === p.range ? "bg-black/10 font-medium dark:bg-white/15" : "opacity-70 hover:opacity-100"}`}
        >
          {t.ranges[r]}
        </Link>
      ))}
    </nav>
  );
}

export function ScopeLine({ p, base, t }: { p: EndpointParams; base: string; t: T }) {
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="opacity-70">{t.scope}:</span>
      {p.service ? (
        <>
          <span className="rounded-full border border-sky-300 bg-sky-50 px-2 py-0.5 font-medium dark:border-sky-700 dark:bg-sky-950/40">
            {p.service}
          </span>
          {p.instances.map((i) => (
            <span key={i} className="rounded-full border border-black/15 px-2 py-0.5 font-mono dark:border-white/20">
              {i}
            </span>
          ))}
          <Link href={`${base}${endpointSearch(p, { service: undefined, instances: [] })}`} className="text-sky-600 hover:underline dark:text-sky-400">
            {t.clearScope}
          </Link>
        </>
      ) : (
        <span>{t.allServices}</span>
      )}
    </p>
  );
}
