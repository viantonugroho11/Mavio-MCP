"use client";

import type React from "react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { SchemaTree } from "./schema-tree";
import { CodeBlock, Empty, SearchInput, Segmented } from "./ui";
import type { ToolInfo } from "@/lib/api";

export interface ToolEntry {
  serverId: string;
  tool: ToolInfo;
}

function requiredCount(schema: Record<string, unknown>): number {
  const r = (schema as { required?: unknown }).required;
  return Array.isArray(r) ? r.length : 0;
}

function propCount(schema: Record<string, unknown>): number {
  const p = (schema as { properties?: Record<string, unknown> }).properties;
  return p ? Object.keys(p).length : 0;
}

/**
 * Searchable tool list. Each row opens to show its input schema as a tree or raw JSON,
 * and links straight into the playground with the tool preselected.
 */
export function ToolExplorer({
  tools,
  showServer = false,
  serverId,
}: {
  tools: ToolInfo[] | ToolEntry[];
  showServer?: boolean;
  serverId?: string;
}): React.JSX.Element {
  const entries: ToolEntry[] = useMemo(
    () =>
      (tools as Array<ToolInfo | ToolEntry>).map((t) =>
        "tool" in t ? t : { serverId: serverId ?? "", tool: t },
      ),
    [tools, serverId],
  );
  const [q, setQ] = useState("");
  const [view, setView] = useState<"tree" | "json">("tree");
  const [open, setOpen] = useState<string | null>(entries.length === 1 ? key(entries[0]!) : null);

  const filtered = useMemo(() => {
    const needle = q.trim().toLowerCase();
    if (!needle) return entries;
    return entries.filter((e) =>
      `${e.serverId} ${e.tool.name} ${e.tool.description ?? ""}`.toLowerCase().includes(needle),
    );
  }, [entries, q]);

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <SearchInput
          label="Search tools"
          value={q}
          onChange={setQ}
          placeholder={showServer ? "Search tool, description or server" : "Search tool or description"}
          className="w-full sm:w-80"
        />
        <Segmented
          label="Schema view"
          value={view}
          onChange={setView}
          options={[
            { value: "tree", label: "Tree" },
            { value: "json", label: "JSON" },
          ]}
        />
        <span className="tabular ml-auto text-xs text-muted">
          {filtered.length} of {entries.length}
        </span>
      </div>

      {filtered.length === 0 ? (
        <Empty title={entries.length ? "No tools match" : "No tools"}>
          {entries.length ? "Try a shorter search." : "This server has no capability snapshot yet."}
        </Empty>
      ) : (
        <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-panel">
          {filtered.map((e) => {
            const k = key(e);
            const isOpen = open === k;
            const req = requiredCount(e.tool.inputSchema);
            const props = propCount(e.tool.inputSchema);
            return (
              <li key={k}>
                <div className="flex items-start gap-3 px-4 py-3">
                  <button
                    type="button"
                    aria-expanded={isOpen}
                    aria-controls={`schema-${k}`}
                    onClick={() => setOpen(isOpen ? null : k)}
                    className="flex min-w-0 flex-1 items-start gap-3 text-left"
                  >
                    <svg
                      width="10"
                      height="10"
                      viewBox="0 0 10 10"
                      aria-hidden="true"
                      className={`mt-1.5 shrink-0 text-subtle transition-transform ${isOpen ? "rotate-90" : ""}`}
                    >
                      <path d="M3 1.5L6.5 5 3 8.5" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
                    </svg>
                    <span className="min-w-0">
                      <span className="block font-mono text-[0.8125rem] text-ink">
                        {showServer && <span className="text-muted">{e.serverId}.</span>}
                        {e.tool.name}
                      </span>
                      {e.tool.description && (
                        <span className={`mt-0.5 block text-sm text-muted ${isOpen ? "" : "line-clamp-1"}`}>
                          {e.tool.description}
                        </span>
                      )}
                    </span>
                  </button>
                  <span className="hidden shrink-0 pt-0.5 text-xs text-subtle sm:block tabular">
                    {props} {props === 1 ? "param" : "params"}
                    {req > 0 && `, ${req} required`}
                  </span>
                  <Link
                    href={`/playground?server=${encodeURIComponent(e.serverId)}&tool=${encodeURIComponent(e.tool.name)}`}
                    className="shrink-0 rounded border border-rule-strong px-2 py-0.5 text-xs text-ink hover:border-accent hover:text-accent"
                  >
                    Run
                  </Link>
                </div>
                {isOpen && (
                  <div id={`schema-${k}`} className="border-t border-rule bg-ground px-4 py-3">
                    {view === "json" ? (
                      <CodeBlock value={e.tool.inputSchema} title="inputSchema" />
                    ) : (
                      <SchemaTree schema={e.tool.inputSchema} />
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function key(e: ToolEntry): string {
  return `${e.serverId}::${e.tool.name}`.replace(/[^a-zA-Z0-9_-]/g, "_");
}
