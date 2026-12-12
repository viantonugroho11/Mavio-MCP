"use client";

import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { listServers, type ServerRow } from "@/lib/api";
import { sourceLabel } from "@/lib/format";
import { NAV_ITEMS } from "./nav";

interface Entry {
  id: string;
  label: string;
  hint: string;
  href: string;
  haystack: string;
}

/** Cmd/Ctrl+K: jump to any page or registered server. Servers load the first time it opens. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }): React.JSX.Element {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [servers, setServers] = useState<ServerRow[] | null>(null);

  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) {
      d.showModal();
      setQ("");
      setActive(0);
      inputRef.current?.focus();
      if (servers === null) {
        listServers()
          .then(setServers)
          .catch(() => setServers([]));
      }
    }
    if (!open && d.open) d.close();
  }, [open, servers]);

  const entries = useMemo<Entry[]>(() => {
    const pages: Entry[] = NAV_ITEMS.map((n) => ({
      id: `page:${n.href}`,
      label: n.label,
      hint: "Page",
      href: n.href,
      haystack: `${n.label} ${n.keywords ?? ""}`.toLowerCase(),
    }));
    const srv: Entry[] = (servers ?? []).flatMap((s) => [
      {
        id: `server:${s.id}`,
        label: s.id,
        hint: `Server · ${sourceLabel(s.sourceType)}`,
        href: `/servers/${encodeURIComponent(s.id)}`,
        haystack: `${s.id} ${s.name} server`.toLowerCase(),
      },
      {
        id: `traces:${s.id}`,
        label: `${s.id} traces`,
        hint: "Traces",
        href: `/servers/${encodeURIComponent(s.id)}/traces`,
        haystack: `${s.id} traces`.toLowerCase(),
      },
    ]);
    return [...pages, ...srv];
  }, [servers]);

  const results = useMemo(() => {
    const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const list = words.length ? entries.filter((e) => words.every((w) => e.haystack.includes(w))) : entries.filter((e) => !e.id.startsWith("traces:"));
    return list.slice(0, 30);
  }, [entries, q]);

  useEffect(() => setActive(0), [q]);

  const go = (e: Entry | undefined): void => {
    if (!e) return;
    onClose();
    router.push(e.href);
  };

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
      aria-label="Jump to"
      className="mt-[12vh] w-[min(36rem,calc(100vw-2rem))] rounded-lg bg-panel p-0 text-ink shadow-pop"
    >
      <div className="flex items-center gap-2 border-b border-rule px-3">
        <svg width="14" height="14" viewBox="0 0 16 16" fill="none" aria-hidden="true" className="text-subtle">
          <circle cx="7" cy="7" r="4.5" stroke="currentColor" strokeWidth="1.5" />
          <path d="M10.5 10.5L14 14" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
        </svg>
        <input
          ref={inputRef}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((a) => Math.min(a + 1, results.length - 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((a) => Math.max(a - 1, 0));
            } else if (e.key === "Enter") {
              e.preventDefault();
              go(results[active]);
            }
          }}
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={results[active] ? `opt-${active}` : undefined}
          placeholder="Search pages and servers"
          className="h-11 flex-1 bg-transparent text-sm text-ink placeholder:text-subtle focus:outline-none"
        />
        <kbd className="kbd">esc</kbd>
      </div>
      <ul id="palette-list" role="listbox" className="max-h-80 overflow-y-auto p-1.5 scrollbar-thin">
        {results.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">No matches</li>}
        {results.map((r, i) => (
          <li
            key={r.id}
            id={`opt-${i}`}
            role="option"
            aria-selected={i === active}
            onMouseMove={() => setActive(i)}
            onClick={() => go(r)}
            className={`flex cursor-pointer items-center justify-between gap-3 rounded px-3 py-2 text-sm ${
              i === active ? "bg-raised text-ink" : "text-muted"
            }`}
          >
            <span className={`truncate ${r.hint === "Page" ? "" : "font-mono text-[0.8125rem]"}`}>{r.label}</span>
            <span className="shrink-0 text-xs text-subtle">{r.hint}</span>
          </li>
        ))}
        {servers === null && <li className="px-3 py-2 text-xs text-subtle">Loading servers…</li>}
      </ul>
    </dialog>
  );
}
