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

export default async function Page() {
  const [locale, dict] = await Promise.all([getLocale(), getDictionary()]);
  const t = dict.services;
  const props = { locale, t, common: dict.common };
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <AutoRefresh seconds={10} />
      <header className="flex flex-wrap items-baseline justify-between gap-x-4 lg:col-span-3">
        <h1 className="text-xl font-semibold">{t.title}</h1>
        <p className="text-sm text-black/60 dark:text-white/60">{t.window}</p>
      </header>
      <div className="lg:col-span-3">
        <Suspense fallback={<Skeleton className="h-24" />}>
          <KpiTiles {...props} />
        </Suspense>
      </div>
      <div className="lg:col-span-3">
        <Suspense fallback={<Skeleton className="h-40" />}>
          <HealthCards {...props} />
        </Suspense>
      </div>
      <div className="lg:col-span-3">
        <Suspense fallback={<Skeleton className="h-64" />}>
          <TrafficPanel locale={locale} t={dict.traffic} />
        </Suspense>
      </div>
      {/* XView draws its own bordered section; a second border here would double it. */}
      <div className="min-w-0 lg:col-span-2">
        <XView locale={locale} t={dict.xview} height={256} />
      </div>
      <Panel className="self-start">
        <Suspense fallback={<Skeleton className="h-40" />}>
          <ResourcesPanel locale={locale} t={dict.resources} />
        </Suspense>
      </Panel>
      <Panel className="lg:col-span-3">
        <Suspense fallback={<Skeleton className="h-64" />}>
          <HotspotsPanel locale={locale} t={dict.hotspots} />
        </Suspense>
      </Panel>
    </div>
  );
}

function Panel({ className = "", children }: { className?: string; children: React.ReactNode }) {
  return <div className={`min-w-0 rounded-lg border border-black/10 p-4 dark:border-white/10 ${className}`}>{children}</div>;
}

function Skeleton({ className }: { className: string }) {
  return <div className={`animate-pulse rounded-lg bg-black/5 dark:bg-white/10 ${className}`} />;
}
