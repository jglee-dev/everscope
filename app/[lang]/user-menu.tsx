import { LogOutIcon, UserIcon } from "@/components/icons";
import { logout } from "@/lib/auth/actions";
import { currentUser } from "@/lib/auth/current-user";
import type { en } from "@/i18n/auth";

/** Username + sign-out (POST via Server Action). Reads the session cookie, so it renders inside <Suspense>. */
export default async function UserMenu({ locale, t }: { locale: string; t: typeof en }) {
  const user = await currentUser();
  return user ? <UserMenuView locale={locale} t={t} user={user} /> : null;
}

/** With user=null: the Suspense fallback, same footprint (fixed-width name), so the header does not shift when it streams in. */
export function UserMenuView({ locale, t, user }: { locale: string; t: typeof en; user: string | null }) {
  return (
    <form action={logout.bind(null, locale)} className="flex items-center gap-1.5 text-sm">
      <span className="flex max-w-40 items-center gap-1.5 text-black/70 dark:text-white/70" title={user ? t.signedInAs.replace("{user}", user) : undefined}>
        <UserIcon />
        {user ? <span className="truncate">{user}</span> : <span className="w-12" />}
      </span>
      <button
        type="submit"
        title={t.logout}
        className="flex items-center gap-1 rounded border border-black/15 px-2 py-1 hover:bg-black/5 dark:border-white/15 dark:hover:bg-white/10"
      >
        <LogOutIcon />
        <span className="sr-only md:not-sr-only">{t.logout}</span>
      </button>
    </form>
  );
}
