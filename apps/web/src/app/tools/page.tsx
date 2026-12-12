"use client";

import type React from "react";
import { useMemo, useState } from "react";
import { getCapabilities, listServers } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { ToolExplorer, type ToolEntry } from "@/components/tool-explorer";
import { ButtonLink, Empty, ErrorNote, Loading, Notice, PageHeader } from "@/components/ui";

/** Every tool from every registered server, read from each server's capability snapshot. */
export default function ToolsPage(): React.JSX.Element {
  const [server, setServer] = useState("all");
  const state = useAsync(async () => {
    const servers = await listServers();
    const caps = await Promise.allSettled(servers.map((s) => getCapabilities(s.id)));
    const entries: ToolEntry[] = [];
    const failed: string[] = [];
    caps.forEach((c, i) => {
      const id = servers[i]!.id;
      if (c.status === "fulfilled") for (const tool of c.value.tools ?? []) entries.push({ serverId: id, tool });
      else failed.push(id);
    });
    return { servers: servers.map((s) => s.id), entries, failed };
  }, []);

  const shown = useMemo(
    () => (state.data?.entries ?? []).filter((e) => server === "all" || e.serverId === server),
    [state.data, server],
  );

  return (
    <div>
      <PageHeader
        title="Tool explorer"
        description="Every tool your agents can call, with its input schema. Run any of them in the playground."
        actions={
          state.data && state.data.servers.length > 0 ? (
            <select aria-label="Server" value={server} onChange={(e) => setServer(e.target.value)} className="field h-8 w-auto py-0">
              <option value="all">All servers</option>
              {state.data.servers.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          ) : undefined
        }
      />
      {state.loading && <Loading label="Reading capability snapshots" />}
      {state.error && <ErrorNote onRetry={() => void state.reload()}>{state.error}</ErrorNote>}
      {state.data && state.data.failed.length > 0 && (
        <div className="mb-4">
          <Notice tone="warning">
            Could not read tools from {state.data.failed.join(", ")}. Their snapshots may not exist yet.
          </Notice>
        </div>
      )}
      {state.data &&
        (state.data.servers.length === 0 ? (
          <Empty title="No servers registered" action={<ButtonLink href="/imports" variant="primary">Add source</ButtonLink>}>
            Tools appear here once a source is imported and approved.
          </Empty>
        ) : (
          <ToolExplorer key={server} tools={shown} showServer={server === "all"} />
        ))}
    </div>
  );
}
