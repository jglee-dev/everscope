"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { DashboardIcon, LogsIcon } from "@/components/icons";
import { currentScope, logsHref } from "./scope-url";

type T = { dashboard: string; logs: string };

/** Sidebar items with the active one highlighted; the Logs link carries the current service/instance. */
export default function NavLinks({ locale, t }: { locale: string; t: T }) {
  const pathname = usePathname();
  const scope = currentScope(pathname, useSearchParams());
  const onLogs = pathname.startsWith(`/${locale}/logs`);
  // Service and trace pages highlight Dashboard (their parent) but are not the Dashboard page itself.
  const exact = onLogs || pathname === `/${locale}`;
  return <NavList locale={locale} t={t} active={onLogs ? "logs" : "dashboard"} exact={exact} logs={logsHref(locale, scope)} />;
}

/** Plain list; also the Suspense fallback before the URL is known (no active item, unscoped links). */
export function NavList({ locale, t, active, exact, logs }: { locale: string; t: T; active?: "dashboard" | "logs"; exact?: boolean; logs?: string }) {
  const items = [
    { key: "dashboard", href: `/${locale}`, label: t.dashboard, Icon: DashboardIcon },
    { key: "logs", href: logs ?? `/${locale}/logs`, label: t.logs, Icon: LogsIcon },
  ] as const;
  return (
    <ul className="grid gap-0.5 text-sm">
      {items.map(({ key, href, label, Icon }) => {
        const on = key === active;
        return (
          <li key={key}>
            <Link
              href={href}
              aria-current={on ? (exact ? "page" : "true") : undefined}
              className={`flex items-center gap-3 rounded-md px-3 py-2 ${
                on
                  ? "bg-black/5 font-medium text-foreground dark:bg-white/10"
                  : "text-black/70 hover:bg-black/5 hover:text-foreground dark:text-white/70 dark:hover:bg-white/5"
              }`}
            >
              <Icon className={`size-4 ${on ? "text-blue-600 dark:text-blue-400" : ""}`} />
              {label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
