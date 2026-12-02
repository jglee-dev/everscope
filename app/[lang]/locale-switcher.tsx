"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { locales, type Locale } from "@/i18n/config";

type Props = { locale: Locale; label: string; names: Record<Locale, string> };

// Swaps the leading /{locale} segment and keeps the rest of the URL (path + query).
export default function LocaleSwitcher({ locale, label, names }: Props) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();

  return (
    <label className="flex items-center gap-2 text-sm">
      <span className="sr-only">{label}</span>
      <select
        value={locale}
        onChange={(e) => {
          const rest = pathname.replace(/^\/[^/]+/, "");
          router.push(`/${e.target.value}${rest}${search ? `?${search}` : ""}`);
        }}
        className="rounded border border-black/15 dark:border-white/15 bg-transparent px-2 py-1"
      >
        {locales.map((l) => (
          <option key={l} value={l}>
            {names[l]}
          </option>
        ))}
      </select>
    </label>
  );
}
