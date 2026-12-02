"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { CloseIcon, LogoIcon, MenuIcon } from "@/components/icons";

type Props = {
  locale: string;
  appName: string;
  t: { label: string; open: string; close: string };
  nav: React.ReactNode;
  header: React.ReactNode;
  children: React.ReactNode;
};

const DRAWER_ID = "app-sidebar";

/** Sidebar (static on lg+, off-canvas drawer below) + header + page content. */
export default function Shell({ locale, appName, t, nav, header, children }: Props) {
  const [open, setOpen] = useState(false);
  const drawer = useRef<HTMLElement>(null);
  const menuButton = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    drawer.current?.querySelector<HTMLElement>("a, button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close();
    };
    // The drawer only exists below lg; growing past it must not leave the page inert.
    const lg = matchMedia("(min-width: 64rem)");
    const onResize = () => lg.matches && setOpen(false);
    window.addEventListener("keydown", onKey);
    lg.addEventListener("change", onResize);
    return () => {
      window.removeEventListener("keydown", onKey);
      lg.removeEventListener("change", onResize);
    };
  }, [open]);

  function close() {
    setOpen(false);
    menuButton.current?.focus();
  }

  return (
    <div className="flex min-h-screen">
      {open && <div className="fixed inset-0 z-30 bg-black/40 lg:hidden" onClick={close} aria-hidden="true" />}
      <aside
        id={DRAWER_ID}
        ref={drawer}
        // Modal only while open as a drawer; on lg+ it is a plain landmark.
        role={open ? "dialog" : undefined}
        aria-modal={open || undefined}
        aria-label={open ? t.label : undefined}
        // Closing after a link click; the drawer would otherwise stay open over the new page.
        onClick={(e) => {
          if ((e.target as HTMLElement).closest("a")) setOpen(false);
        }}
        className={`fixed inset-y-0 left-0 z-40 flex w-56 shrink-0 flex-col border-r border-black/10 bg-background transition-transform dark:border-white/10 lg:sticky lg:top-0 lg:h-screen lg:translate-x-0 lg:visible ${
          open ? "" : "invisible -translate-x-full"
        }`}
      >
        <div className="flex h-14 items-center justify-between px-4">
          <Link href={`/${locale}`} className="flex items-center gap-2 text-base font-semibold tracking-tight">
            <LogoIcon className="size-5 text-blue-600 dark:text-blue-400" />
            {appName}
          </Link>
          <button
            type="button"
            onClick={close}
            aria-label={t.close}
            title={t.close}
            className="rounded p-1 text-black/60 hover:bg-black/5 dark:text-white/60 dark:hover:bg-white/10 lg:hidden"
          >
            <CloseIcon className="size-5" />
          </button>
        </div>
        <nav aria-label={t.label} className="flex-1 overflow-y-auto px-2 py-2">
          {nav}
        </nav>
      </aside>

      {/* inert keeps focus and screen readers inside the open drawer.
          A page marked data-fit-screen (the dashboard) gets the full width and, on large screens, exactly the viewport height. */}
      <div className="flex min-w-0 flex-1 flex-col [@media(min-width:80rem)_and_(min-height:760px)]:has-[[data-fit-screen]]:h-dvh" inert={open}>
        <header className="flex min-h-14 flex-wrap items-center gap-x-4 gap-y-2 border-b border-black/10 px-4 py-2 dark:border-white/10 lg:px-6">
          <button
            ref={menuButton}
            type="button"
            onClick={() => setOpen(true)}
            aria-label={t.open}
            title={t.open}
            aria-expanded={open}
            aria-controls={DRAWER_ID}
            className="-ml-1 rounded p-1 text-black/70 hover:bg-black/5 dark:text-white/70 dark:hover:bg-white/10 lg:hidden"
          >
            <MenuIcon className="size-5" />
          </button>
          {header}
        </header>
        <main className="mx-auto w-full max-w-7xl flex-1 px-6 py-6 has-[[data-fit-screen]]:max-w-none has-[[data-fit-screen]]:py-3 [@media(min-width:80rem)_and_(min-height:760px)]:has-[[data-fit-screen]]:min-h-0">{children}</main>
      </div>
    </div>
  );
}
