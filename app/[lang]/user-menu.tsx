import Link from "next/link";
import { LogOutIcon, UserIcon } from "@/components/icons";
import { logout } from "@/lib/auth/actions";
import { currentAccount, type Account } from "@/lib/auth/current-user";
import type { en } from "@/i18n/auth";

/**
 * Username (links to the account page), the user admin link for admins, and sign-out (POST via Server Action).
 * Reads the session cookie and the user row, so it renders inside <Suspense>.
 */
export default async function UserMenu({ locale, t }: { locale: string; t: typeof en }) {
  // ClickHouse down (or the user just disabled): still offer sign-out.
  return <UserMenuView locale={locale} t={t} account={await currentAccount().catch(() => null)} />;
}

/** With account=null: the Suspense fallback, same footprint (fixed-width name), so the header does not shift when it streams in. */
export function UserMenuView({ locale, t, account }: { locale: string; t: typeof en; account: Account | null }) {
  const link = "rounded px-1.5 py-1 hover:bg-black/5 dark:hover:bg-white/10";
  return (
    <form action={logout.bind(null, locale)} className="flex items-center gap-1.5 text-sm">
      {account ? (
        <Link
          href={`/${locale}/account`}
          aria-label={`${t.account}: ${account.username}`}
          title={`${t.signedInAs.replace("{user}", account.username)} · ${t.account}`}
          className={`flex max-w-40 items-center gap-1.5 text-black/70 dark:text-white/70 ${link}`}
        >
          <UserIcon />
          <span className="truncate">{account.username}</span>
        </Link>
      ) : (
        <span className="flex items-center gap-1.5 px-1.5 text-black/70 dark:text-white/70">
          <UserIcon />
          <span className="w-12" />
        </span>
      )}
      {account?.role === "admin" && (
        <Link href={`/${locale}/settings/users`} className={`text-black/70 dark:text-white/70 ${link}`}>
          {t.users}
        </Link>
      )}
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
