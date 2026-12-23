"use client";

import type React from "react";
import Link from "next/link";
import { useMemo, useState } from "react";
import { listRuns, type PlaygroundRun } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { dateTime, relativeTime } from "@/lib/format";
import { Badge, ButtonLink, CodeBlock, Empty, ErrorNote, Loading, PageHeader, Panel, SearchInput, Segmented } from "@/components/ui";

type StatusFilter = "all" | "ok" | "error";

export default function RunHistoryPage(): React.JSX.Element {
  const { data, error, loading, reload } = useAsync(() => listRuns(), []);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const runs = useMemo(() => data ?? [], [data]);
  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return runs.filter(
      (r) => (status === "all" || r.status === status) && (!needle || `${r.serverId}.${r.toolName}`.toLowerCase().includes(needle)),
    );
  }, [runs, q, status]);
  const selected: PlaygroundRun | undefined = rows.find((r) => r.id === selectedId) ?? rows[0];

  return (
    <div>
      <PageHeader
        title="Run history"
        description="Every call made from the playground, newest first."
        actions={<ButtonLink href="/playground" variant="primary">Open playground</ButtonLink>}
      />
      {error && <ErrorNote onRetry={() => void reload()}>{error}</ErrorNote>}
      {loading && !data && <Loading label="Loading runs" />}
      {data && runs.length === 0 && (
        <Empty title="No runs yet" action={<ButtonLink href="/playground">Open playground</ButtonLink>}>
          Runs are recorded when you call a tool from the playground.
        </Empty>
      )}

      {runs.length > 0 && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <SearchInput label="Search runs" value={q} onChange={setQ} placeholder="server.tool" className="w-full sm:w-64" />
            <Segmented
              label="Status"
              value={status}
              onChange={setStatus}
              options={[
                { value: "all", label: "All", count: runs.length },
                { value: "ok", label: "OK", count: runs.filter((r) => r.status === "ok").length },
                { value: "error", label: "Error", count: runs.filter((r) => r.status === "error").length },
              ]}
            />
          </div>

          <div className="grid gap-5 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
            <Panel className="max-h-[70vh] overflow-y-auto scrollbar-thin">
              {rows.length === 0 ? (
                <p className="px-4 py-6 text-center text-sm text-muted">No runs match.</p>
              ) : (
                <ul className="divide-y divide-rule" role="listbox" aria-label="Runs">
                  {rows.map((r) => {
                    const on = selected?.id === r.id;
                    return (
                      <li key={r.id} role="option" aria-selected={on}>
                        <button
                          type="button"
                          onClick={() => setSelectedId(r.id)}
                          className={`w-full px-4 py-2.5 text-left transition-colors ${on ? "bg-raised" : "hover:bg-panel-hover"}`}
                        >
                          <span className="flex items-center gap-2">
                            <span className={`lamp ${r.status === "ok" ? "lamp-on" : "lamp-off"}`} aria-hidden="true" />
                            <span className="truncate font-mono text-xs">
                              <span className="text-muted">{r.serverId}.</span>
                              {r.toolName}
                            </span>
                            <span className="tabular ml-auto shrink-0 text-xs text-muted">{r.latencyMs} ms</span>
                          </span>
                          <span className="mt-0.5 block pl-4 text-xs text-subtle">{relativeTime(r.invokedAt)}</span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </Panel>

            {selected && (
              <div className="min-w-0 space-y-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <h2 className="font-mono text-sm font-semibold">
                      {selected.serverId}.{selected.toolName}
                    </h2>
                    <p className="mt-0.5 text-xs text-muted">
                      {dateTime(selected.invokedAt)} · <span className="tabular">{selected.latencyMs} ms</span> ·{" "}
                      <Badge tone={selected.status === "ok" ? "success" : "danger"}>{selected.status}</Badge>
                    </p>
                  </div>
                  <Link
                    href={`/playground?server=${encodeURIComponent(selected.serverId)}&tool=${encodeURIComponent(selected.toolName)}`}
                    className="text-xs text-accent hover:underline"
                  >
                    Open tool in playground
                  </Link>
                </div>
                <CodeBlock value={selected.arguments} title="Arguments" maxHeight="max-h-60" />
                <CodeBlock
                  value={selected.response}
                  title="Response"
                  tone={selected.status === "error" ? "danger" : undefined}
                  maxHeight="max-h-[28rem]"
                />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
