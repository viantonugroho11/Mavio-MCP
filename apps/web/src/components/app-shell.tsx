"use client";

import Link from "next/link";
import { useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { fetchMe, logout, type Me } from "@/lib/api";
import { isSingleUser } from "@/lib/auth-mode";

const NAV = [
  { href: "/", label: "Servers", match: (p: string) => p === "/" || p.startsWith("/servers") },
  { href: "/playground", label: "Playground", match: (p: string) => p.startsWith("/playground") },
  { href: "/imports", label: "Add a source", match: (p: string) => p.startsWith("/imports") },
  { href: "/space", label: "Apps", match: (p: string) => p.startsWith("/space") },
];

/** The login page stands alone: no navigation until someone is signed in. */
export function AppShell({ children }: { children: ReactNode }): JSX.Element {
  const pathname = usePathname();
  if (pathname === "/login") return <>{children}</>;
  return (
    <div className="min-h-screen md:grid md:grid-cols-[15rem_1fr]">
      <Rail pathname={pathname} />
      <main className="min-w-0 px-5 py-8 md:px-12 md:py-12">
        <div className="max-w-[68rem]">{children}</div>
      </main>
    </div>
  );
}

function Wordmark(): JSX.Element {
  return (
    <Link href="/" className="flex items-center gap-2.5 text-ink" aria-label="Mavio home">
      <svg width="22" height="22" viewBox="0 0 22 22" aria-hidden="true">
        {/* A patch point: one jack with a cable leaving it. */}
        <circle cx="7" cy="11" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle cx="7" cy="11" r="1.75" fill="#0E7C7B" />
        <path d="M12 11h4.5a3.5 3.5 0 0 0 3.5-3.5V3" fill="none" stroke="#0E7C7B" strokeWidth="2" strokeLinecap="round" />
      </svg>
      <span className="text-[1.125rem] font-bold tracking-tight">Mavio</span>
    </Link>
  );
}

function Rail({ pathname }: { pathname: string }): JSX.Element {
  const [me, setMe] = useState<Me | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    fetchMe()
      .then(setMe)
      .catch(() => setMe(null));
  }, []);

  useEffect(() => setOpen(false), [pathname]);

  async function signOut(): Promise<void> {
    await logout();
    window.location.href = "/login";
  }

  const who = isSingleUser() ? "Owner" : (me?.displayName ?? me?.email ?? me?.principal.id ?? "");

  return (
    <aside className="md:sticky md:top-0 md:h-screen md:border-r border-rule bg-ground flex flex-col">
      <div className="flex items-center justify-between px-5 h-14 md:h-auto md:pt-7 md:pb-8 border-b md:border-b-0 border-rule">
        <Wordmark />
        <button
          type="button"
          className="md:hidden text-sm font-medium text-ink px-2 py-1 rounded"
          aria-expanded={open}
          aria-controls="primary-nav"
          onClick={() => setOpen((v) => !v)}
        >
          {open ? "Close" : "Menu"}
        </button>
      </div>

      <nav id="primary-nav" aria-label="Primary" className={`${open ? "block" : "hidden"} md:block px-3 py-3 md:py-0`}>
        <ul className="space-y-0.5">
          {NAV.map(({ href, label, match }) => {
            const active = match(pathname);
            return (
              <li key={href}>
                <Link
                  href={href}
                  aria-current={active ? "page" : undefined}
                  className={`flex items-center gap-3 px-2.5 py-2 rounded text-[0.9375rem] transition-colors ${
                    active ? "text-ink font-semibold bg-panel" : "text-muted hover:text-ink"
                  }`}
                >
                  <span
                    aria-hidden="true"
                    className={`w-2 h-2 rounded-full border ${active ? "bg-accent border-accent" : "border-subtle"}`}
                  />
                  {label}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>

      <div className={`${open ? "block" : "hidden"} md:block mt-auto px-5 py-5 md:border-t border-rule`}>
        {isSingleUser() ? (
          <p className="text-sm text-muted">
            Signed in as <span className="text-ink font-medium">Owner</span>
            <span className="block text-xs text-subtle mt-0.5">Single-user mode</span>
          </p>
        ) : me ? (
          <div className="flex items-center justify-between gap-3">
            <span className="text-sm text-ink font-medium truncate" title={who}>
              {who}
            </span>
            <button
              type="button"
              onClick={() => void signOut()}
              className="text-sm text-muted hover:text-ink underline-offset-4 hover:underline shrink-0"
            >
              Sign out
            </button>
          </div>
        ) : null}
      </div>
    </aside>
  );
}
