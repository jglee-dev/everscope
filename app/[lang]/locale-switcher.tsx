"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { GlobeIcon } from "@/components/icons";
import { locales, type Locale } from "@/i18n/config";

type Props = { locale: Locale; label: string; names: Record<Locale, string> };

// Swaps the leading /{locale} segment and keeps the rest of the URL (path + query).
export default function LocaleSwitcher({ locale, label, names }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const go = (next: string) => router.push(`/${next}${pathname.replace(/^\/[^/]+/, "")}${search ? `?${search}` : ""}`);
  return <Picker locale={locale} label={label} names={names} onChange={go} />;
}

/** Same control without the URL hooks: the Suspense fallback, so the header does not shift when it loads. */
export function Picker({ locale, label, names, onChange }: Props & { onChange?: (locale: string) => void }) {
  return (
    <label className="flex items-center gap-1.5 text-sm" title={label}>
      <span className="sr-only text-black/60 md:not-sr-only dark:text-white/60">{label}</span>
      <span className="relative flex items-center">
        <select
          value={locale}
          disabled={!onChange}
          onChange={(e) => onChange?.(e.target.value)}
          aria-label={label}
          className="rounded border border-black/15 dark:border-white/15 bg-transparent py-1 pr-2 pl-7"
        >
          {locales.map((l) => (
            <option key={l} value={l}>
              {names[l]}
            </option>
          ))}
        </select>
        <GlobeIcon className="pointer-events-none absolute left-2 size-4 text-black/60 dark:text-white/60" />
      </span>
    </label>
  );
}
