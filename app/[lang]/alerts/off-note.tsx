import { Suspense } from "react";
import Link from "next/link";
import { ensureChannelTables, loadChannels, usable } from "@/lib/alert-channels";
import type { Locale } from "@/i18n/config";
import type { Dictionary } from "@/i18n/dictionary";

type Props = { locale: Locale; t: Dictionary["channels"]; search: string };

/** Shown while no channel can be sent to: alerts are then recorded only. `search` = the alerts view, for the channels page's back link. */
export default function OffNote(props: Props) {
  return (
    <Suspense fallback={null}>
      <Note {...props} />
    </Suspense>
  );
}

export const NoChannelNote = ({ children }: { children: React.ReactNode }) => (
  <p className="rounded-md border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-950/40 dark:text-amber-200">{children}</p>
);

async function Note({ locale, t, search }: Props) {
  await ensureChannelTables();
  if ((await loadChannels()).some(usable)) return null;
  return (
    <NoChannelNote>
      {t.none}{" "}
      <Link href={`/${locale}/alerts/channels${search}`} className="font-medium underline">
        {t.setUp}
      </Link>
    </NoChannelNote>
  );
}
