"use client";

import type React from "react";
import Link from "next/link";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { fetchMe, logout, type Me } from "@/lib/api";
import { isSingleUser } from "@/lib/auth-mode";
import { NAV, crumbs } from "./nav";
import { CommandPalette } from "./command-palette";

/** Pages that stand alone: sign-in, and the OAuth consent screen an end user lands on from another app. */
const BARE = (p: string): boolean => p === "/login" || p.startsWith("/space/consent");

export function AppShell({ children }: { children: ReactNode }): React.JSX.Element {
  const pathname = usePathname();
  const [navOpen, setNavOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  useEffect(() => setNavOpen(false), [pathname]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setPaletteOpen((v) => !v);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  if (pathname === "/login") return <>{children}</>;
  if (BARE(pathname)) {
    return <main className="min-h-screen bg-ground px-5 py-16">{children}</main>;
  }

  return (
    <div className="min-h-screen bg-ground lg:grid lg:grid-cols-[15rem_minmax(0,1fr)]">
      <a
        href="#main"
        className="sr-only z-50 rounded bg-accent px-3 py-2 text-accent-ink focus:not-sr-only focus:fixed focus:left-3 focus:top-3"
      >
        Skip to content
      </a>
      <Sidebar pathname={pathname} open={navOpen} onClose={() => setNavOpen(false)} onSearch={() => setPaletteOpen(true)} />
      <div className="flex min-w-0 flex-col">
        <TopBar pathname={pathname} onMenu={() => setNavOpen(true)} onSearch={() => setPaletteOpen(true)} />
        <main id="main" className="min-w-0 flex-1 px-4 py-6 sm:px-6 lg:px-8">
          <div className="mx-auto max-w-[84rem]">{children}</div>
        </main>
      </div>
      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} />
    </div>
  );
}

function Wordmark(): React.JSX.Element {
  return (
    <Link href="/" className="flex items-center gap-2 text-ink" aria-label="Mavio overview">
      <svg width="20" height="20" viewBox="0 0 22 22" aria-hidden="true">
        {/* A patch point: one jack with a cable leaving it. */}
        <circle cx="7" cy="11" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle cx="7" cy="11" r="1.75" className="fill-accent" />
        <path d="M12 11h4.5a3.5 3.5 0 0 0 3.5-3.5V3" fill="none" className="stroke-accent" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span className="text-[0.9375rem] font-bold tracking-tight">Mavio</span>
    </Link>
  );
}

function Sidebar({
  pathname,
  open,
  onClose,
  onSearch,
}: {
  pathname: string;
  open: boolean;
  onClose: () => void;
  onSearch: () => void;
}): React.JSX.Element {
  return (
    <>
      {open && <div className="fixed inset-0 z-30 bg-black/60 lg:hidden" onClick={onClose} aria-hidden="true" />}
      <aside
        aria-label="Sidebar"
        className={`fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-rule bg-rail transition-transform lg:sticky lg:top-0 lg:z-auto lg:h-screen lg:translate-x-0 ${
          open ? "translate-x-0" : "-translate-x-full"
        }`}
      >
        <div className="flex h-12 items-center justify-between px-4">
          <Wordmark />
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-muted hover:text-ink lg:hidden"
            aria-label="Close navigation"
          >
            <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
              <path d="M3 3l8 8M11 3l-8 8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>

        <WorkspaceLabel />

        <div className="px-3 pb-2">
          <button
            type="button"
            onClick={onSearch}
            className="flex h-8 w-full items-center gap-2 rounded border border-rule bg-panel px-2.5 text-sm text-subtle transition-colors hover:border-rule-strong hover:text-muted"
          >
            <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
              <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
            </svg>
            Jump to…
            <span className="ml-auto flex gap-0.5">
              <kbd className="kbd">⌘</kbd>
              <kbd className="kbd">K</kbd>
            </span>
          </button>
        </div>

        <nav aria-label="Primary" className="flex-1 overflow-y-auto px-3 pb-4 scrollbar-thin">
          {NAV.map((g, gi) => (
            <Fragment key={g.label ?? gi}>
              {g.label && <p className="mb-1 mt-4 px-2 text-2xs font-medium text-subtle">{g.label}</p>}
              <ul className="space-y-px">
                {g.items.map((item) => {
                  const active = item.match(pathname);
                  return (
                    <li key={item.href}>
                      <Link
                        href={item.href}
                        aria-current={active ? "page" : undefined}
                        className={`flex h-8 items-center rounded px-2 text-sm transition-colors ${
                          active ? "bg-raised font-medium text-ink" : "text-muted hover:bg-panel-hover hover:text-ink"
                        }`}
                      >
                        <span
                          aria-hidden="true"
                          className={`mr-2.5 h-1.5 w-1.5 rounded-full ${active ? "bg-accent" : "bg-transparent"}`}
                        />
                        {item.label}
                      </Link>
                    </li>
                  );
                })}
              </ul>
            </Fragment>
          ))}
        </nav>

        <Account />
      </aside>
    </>
  );
}

/** The workspace comes from the signed-in principal. There is no switcher because the API has no workspace list. */
function WorkspaceLabel(): React.JSX.Element | null {
  const me = useMe();
  const ws = isSingleUser() ? "default" : me?.principal.workspaceId;
  if (!ws) return null;
  return (
    <div className="mx-3 mb-3 flex items-center justify-between rounded border border-rule px-2.5 py-1.5">
      <span className="text-2xs text-subtle">Workspace</span>
      <span className="truncate font-mono text-xs text-ink">{ws}</span>
    </div>
  );
}

let meCache: Promise<Me | null> | null = null;
function useMe(): Me | null {
  const [me, setMe] = useState<Me | null>(null);
  useEffect(() => {
    if (isSingleUser()) return;
    meCache ??= fetchMe().catch(() => null);
    void meCache.then(setMe);
  }, []);
  return me;
}

function Account(): React.JSX.Element | null {
  const me = useMe();
  async function signOut(): Promise<void> {
    await logout();
    meCache = null;
    window.location.href = "/login";
  }
  if (isSingleUser()) {
    return (
      <div className="border-t border-rule px-4 py-3 text-xs">
        <p className="text-ink">Owner</p>
        <p className="text-subtle">Single-user mode</p>
      </div>
    );
  }
  if (!me) return null;
  const who = me.displayName ?? me.email ?? me.principal.id;
  return (
    <div className="flex items-center justify-between gap-2 border-t border-rule px-4 py-3">
      <div className="min-w-0 text-xs">
        <p className="truncate text-ink" title={who}>
          {who}
        </p>
        <p className="truncate text-subtle">{me.principal.type}</p>
      </div>
      <button
        type="button"
        onClick={() => void signOut()}
        className="shrink-0 rounded px-2 py-1 text-xs text-muted hover:bg-panel-hover hover:text-ink"
      >
        Sign out
      </button>
    </div>
  );
}

function TopBar({ pathname, onMenu, onSearch }: { pathname: string; onMenu: () => void; onSearch: () => void }): React.JSX.Element {
  const trail = crumbs(pathname);
  return (
    <div className="sticky top-0 z-20 flex h-12 items-center gap-3 border-b border-rule bg-ground/95 px-4 backdrop-blur sm:px-6 lg:px-8">
      <button
        type="button"
        onClick={onMenu}
        className="-ml-1 rounded p-1.5 text-muted hover:bg-panel-hover hover:text-ink lg:hidden"
        aria-label="Open navigation"
      >
        <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M2 4h12M2 8h12M2 12h12" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
      <nav aria-label="Breadcrumb" className="min-w-0 flex-1">
        <ol className="flex min-w-0 items-center gap-1.5 text-sm">
          {trail.map((c, i) => {
            const last = i === trail.length - 1;
            return (
              <li key={c.href} className="flex min-w-0 items-center gap-1.5">
                {i > 0 && <span className="text-subtle" aria-hidden="true">/</span>}
                {last ? (
                  <span aria-current="page" className="truncate text-ink">
                    {c.label}
                  </span>
                ) : (
                  <Link href={c.href} className="truncate text-muted hover:text-ink">
                    {c.label}
                  </Link>
                )}
              </li>
            );
          })}
        </ol>
      </nav>
      <button
        type="button"
        onClick={onSearch}
        className="rounded p-1.5 text-muted hover:bg-panel-hover hover:text-ink lg:hidden"
        aria-label="Jump to"
      >
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" aria-hidden="true">
          <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
      </button>
    </div>
  );
}
