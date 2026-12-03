"use client";

import { useParams } from "next/navigation";
import { defaultLocale, hasLocale } from "@/i18n/config";
import * as common from "@/i18n/common";

// Client Component: root-params/getDictionary are unavailable here, so read the locale from the URL.
export default function Error({ retry }: { error: unknown; retry: () => void }) {
  const { lang } = useParams<{ lang: string }>();
  const t = common[hasLocale(lang) ? lang : defaultLocale];
  return (
    <div role="alert" className="py-16 text-center space-y-3">
      <p className="font-medium">{t.error}</p>
      <button
        type="button"
        onClick={() => retry()}
        className="rounded border border-black/15 dark:border-white/20 px-3 py-1 text-sm hover:bg-black/5 dark:hover:bg-white/10"
      >
        {t.retry}
      </button>
    </div>
  );
}
