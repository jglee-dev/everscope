import type { Metadata } from "next";
import { Suspense } from "react";
import AutoRefresh from "@/components/auto-refresh";
import { getDictionary, getLocale } from "@/i18n/dictionary";
import XView from "./services/[service]/xview";
import { HealthCards, KpiTiles } from "./_dashboard/overview";
import TrafficPanel from "./_dashboard/traffic";
import HotspotsPanel from "./_dashboard/hotspots";
import ResourcesPanel from "./_dashboard/resources";

export async function generateMetadata(): Promise<Metadata> {
  const { services, common } = await getDictionary();
  return { title: `${services.title} · ${common.appName}` };
}

// Large screens (the [@media(min-width:80rem)_and_(min-height:760px)] variant: >= 1280px wide and >= 760px tall) get a one-screen grid with no page scroll:
//   KPI strip
//   health + resources | X-View over traffic
//   hotspots
// Anything smaller stacks the same panels and scrolls as a normal page.
export default async function Page() {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.services;
  const props = { locale, t, common: dict.common };
  return (
    <div
      data-fit-screen
      className="grid gap-3 [@media(min-width:80rem)_and_(min-height:760px)]:h-full [@media(min-width:80rem)_and_(min-height:760px)]:grid-cols-[19rem_minmax(0,1fr)] [@media(min-width:80rem)_and_(min-height:760px)]:grid-rows-[auto_minmax(0,1fr)_auto] [@media(min-width:80rem)_and_(min-height:760px)]:2xl:grid-cols-[23rem_minmax(0,1fr)]"
    >
      <AutoRefresh seconds={10} />
      <header className="flex flex-col gap-3 [@media(min-width:80rem)_and_(min-height:760px)]:col-span-2 [@media(min-width:80rem)_and_(min-height:760px)]:flex-row [@media(min-width:80rem)_and_(min-height:760px)]:items-stretch">
        <div className="flex shrink-0 flex-wrap items-baseline gap-x-3 [@media(min-width:80rem)_and_(min-height:760px)]:max-w-36 [@media(min-width:80rem)_and_(min-height:760px)]:flex-col [@media(min-width:80rem)_and_(min-height:760px)]:justify-center [@media(min-width:80rem)_and_(min-height:760px)]:gap-0.5">
          <h1 className="text-xl font-semibold">{t.title}</h1>
          <p className="text-xs text-black/60 dark:text-white/60">{t.window}</p>
        </div>
        <div className="min-w-0 flex-1">
          <Suspense fallback={<Skeleton className="h-14" />}>
            <KpiTiles {...props} />
          </Suspense>
        </div>
      </header>

      <div className="grid min-h-0 gap-3 lg:grid-cols-2 [@media(min-width:80rem)_and_(min-height:760px)]:flex [@media(min-width:80rem)_and_(min-height:760px)]:flex-col">
        <Panel className="[@media(min-width:80rem)_and_(min-height:760px)]:max-h-[60%] [@media(min-width:80rem)_and_(min-height:760px)]:shrink-0">
          <Suspense fallback={<Skeleton className="h-32" />}>
            <HealthCards {...props} anomaly={dict.anomaly} />
          </Suspense>
        </Panel>
        <Panel className="[@media(min-width:80rem)_and_(min-height:760px)]:flex-1">
          <Suspense fallback={<Skeleton className="h-32" />}>
            <ResourcesPanel locale={locale} t={dict.resources} />
          </Suspense>
        </Panel>
      </div>

      <div className="flex min-h-0 min-w-0 flex-col gap-3">
        {/* XView draws its own bordered section; a second border here would double it. */}
        <XView
          locale={locale}
          t={dict.xview}
          className="flex min-h-0 flex-col rounded-lg border border-zinc-200 px-3 py-2 dark:border-zinc-800 [@media(min-width:80rem)_and_(min-height:760px)]:flex-1"
          canvasBoxClassName="h-64 [@media(min-width:80rem)_and_(min-height:760px)]:h-auto [@media(min-width:80rem)_and_(min-height:760px)]:min-h-24 [@media(min-width:80rem)_and_(min-height:760px)]:flex-1"
        />
        <Suspense fallback={<Skeleton className="h-36 [@media(min-width:80rem)_and_(min-height:760px)]:h-[clamp(7.5rem,22vh-3rem,14rem)] [@media(min-width:80rem)_and_(min-height:760px)]:shrink-0" />}>
          <TrafficPanel locale={locale} t={dict.traffic} />
        </Suspense>
      </div>

      <Panel className="[@media(min-width:80rem)_and_(min-height:760px)]:col-span-2">
        <Suspense fallback={<Skeleton className="h-[14.5rem]" />}>
          <HotspotsPanel locale={locale} t={dict.hotspots} />
        </Suspense>
      </Panel>
    </div>
  );
}

// min-h-0 + flex column: a panel that gets less height than its content scrolls inside instead of growing the page.
function Panel({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <div className={`flex min-h-0 min-w-0 flex-col rounded-lg border border-black/10 px-3 py-2 dark:border-white/10 ${className}`}>{children}</div>;
}

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-black/5 dark:bg-white/10 ${className}`} />;
}
