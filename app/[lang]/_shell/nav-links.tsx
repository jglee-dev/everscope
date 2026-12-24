"use client";

import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ActiveIcon, BellIcon, CallsIcon, DashboardIcon, EndpointsIcon, ErrorsIcon, LogsIcon, MonitorIcon, TargetIcon, TopologyIcon, TracesIcon } from "@/components/icons";
import { currentScope, scopedHref, type ScopedPage } from "./scope-url";

type T = { dashboard: string; topology: string; active: string; traces: string; endpoints: string; errors: string; calls: string; logs: string; slo: string; alerts: string; status: string };
type Key = "dashboard" | "topology" | "status" | ScopedPage;
const SECTIONS = ["topology", "active", "traces", "endpoints", "errors", "calls", "logs", "slo", "alerts"] as const;

/** Sidebar items with the active one highlighted; scoped pages (active, traces, endpoints, errors, calls, logs, slo, alerts) carry the current service/instance. */
export default function NavLinks({ locale, t }: { locale: string; t: T }) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const scope = currentScope(pathname, sp);
  const section = SECTIONS.find((k) => pathname === `/${locale}/${k}` || pathname.startsWith(`/${locale}/${k}/`));
  const status = pathname === `/${locale}/settings/status`;
  // Pages reached from the user menu (account, user admin) highlight nothing; service pages belong to the dashboard.
  const offNav = ["account", "settings"].some((k) => pathname === `/${locale}/${k}` || pathname.startsWith(`/${locale}/${k}/`));
  const active: Key | undefined = section ?? (status ? "status" : offNav ? undefined : "dashboard");
  // Service, trace and error-group pages highlight their parent section but are not that page itself.
  const exact = status || pathname === (active === "dashboard" ? `/${locale}` : `/${locale}/${active}`);
  const hrefs = { active: scopedHref(locale, "active", scope, sp), traces: scopedHref(locale, "traces", scope, sp), endpoints: scopedHref(locale, "endpoints", scope, sp), errors: scopedHref(locale, "errors", scope, sp), calls: scopedHref(locale, "calls", scope, sp), logs: scopedHref(locale, "logs", scope, sp), slo: scopedHref(locale, "slo", scope, sp), alerts: scopedHref(locale, "alerts", scope, sp) };
  return <NavList locale={locale} t={t} active={active} exact={exact} hrefs={hrefs} />;
}

/** Plain list; also the Suspense fallback before the URL is known (no active item, unscoped links). */
export function NavList({ locale, t, active, exact, hrefs }: { locale: string; t: T; active?: Key; exact?: boolean; hrefs?: Record<ScopedPage, string> }) {
  const items = [
    { key: "dashboard", href: `/${locale}`, label: t.dashboard, Icon: DashboardIcon },
    { key: "topology", href: `/${locale}/topology`, label: t.topology, Icon: TopologyIcon },
    { key: "active", href: hrefs?.active ?? `/${locale}/active`, label: t.active, Icon: ActiveIcon },
    { key: "traces", href: hrefs?.traces ?? `/${locale}/traces`, label: t.traces, Icon: TracesIcon },
    { key: "endpoints", href: hrefs?.endpoints ?? `/${locale}/endpoints`, label: t.endpoints, Icon: EndpointsIcon },
    { key: "errors", href: hrefs?.errors ?? `/${locale}/errors`, label: t.errors, Icon: ErrorsIcon },
    { key: "calls", href: hrefs?.calls ?? `/${locale}/calls`, label: t.calls, Icon: CallsIcon },
    { key: "logs", href: hrefs?.logs ?? `/${locale}/logs`, label: t.logs, Icon: LogsIcon },
    { key: "slo", href: hrefs?.slo ?? `/${locale}/slo`, label: t.slo, Icon: TargetIcon },
    { key: "alerts", href: hrefs?.alerts ?? `/${locale}/alerts`, label: t.alerts, Icon: BellIcon },
    { key: "status", href: `/${locale}/settings/status`, label: t.status, Icon: MonitorIcon },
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
