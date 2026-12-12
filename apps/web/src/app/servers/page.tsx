"use client";

import type React from "react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { getMyCredential, listServers, type ServerRow } from "@/lib/api";
import { ConnectDialog } from "@/components/connect-dialog";
import { useAsync } from "@/lib/use-async";
import { relativeTime, sourceLabel, transportTarget } from "@/lib/format";
import {
  Badge,
  ButtonLink,
  Empty,
  ErrorNote,
  Loading,
  PageHeader,
  SearchInput,
  Segmented,
  StatusDot,
  Table,
  Td,
  Th,
} from "@/components/ui";

type StatusFilter = "all" | "healthy" | "attention" | "unknown";
type SortKey = "id" | "source" | "status" | "checked";

export default function ServersPage(): React.JSX.Element {
  const { data, error, loading, reload } = useAsync(() => listServers(), []);
  const [q, setQ] = useState("");
  const [status, setStatus] = useState<StatusFilter>("all");
  const [source, setSource] = useState("all");
  const [sort, setSort] = useState<{ key: SortKey; dir: "asc" | "desc" }>({ key: "id", dir: "asc" });

  const servers = data ?? [];
  // Per-user-credential servers: has the current user connected them yet?
  const [connected, setConnected] = useState<Record<string, boolean>>({});
  const [connecting, setConnecting] = useState<string | null>(null);
  useEffect(() => {
    const needing = (data ?? []).filter((s) => s.metadata?.userCredential);
    if (!needing.length) return;
    void Promise.all(
      needing.map(async (s) => [s.id, (await getMyCredential(s.id).catch(() => null))?.configured ?? false] as const),
    ).then((entries) => setConnected(Object.fromEntries(entries)));
  }, [data]);
  const sources = useMemo(() => Array.from(new Set(servers.map((s) => s.sourceType))).sort(), [servers]);
  const count = (f: StatusFilter): number => servers.filter((s) => matchStatus(s, f)).length;

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const filtered = servers.filter(
      (s) =>
        matchStatus(s, status) &&
        (source === "all" || s.sourceType === source) &&
        (!needle ||
          `${s.id} ${s.name} ${transportTarget(s)} ${(s.tags ?? []).join(" ")}`.toLowerCase().includes(needle)),
    );
    const val = (s: ServerRow): string => {
      if (sort.key === "source") return s.sourceType;
      if (sort.key === "status") return s.status ?? "unknown";
      if (sort.key === "checked") return s.lastCheckedAt ?? "";
      return s.id;
    };
    filtered.sort((a, b) => val(a).localeCompare(val(b)) * (sort.dir === "asc" ? 1 : -1));
    return filtered;
  }, [servers, q, status, source, sort]);

  const toggleSort = (key: SortKey) =>
    setSort((s) => (s.key === key ? { key, dir: s.dir === "asc" ? "desc" : "asc" } : { key, dir: "asc" }));
  const sortOf = (key: SortKey) => (sort.key === key ? sort.dir : null);

  return (
    <div>
      <PageHeader
        title="Servers"
        description="Every source your agents can reach through Mavio."
        actions={
          <>
            <ButtonLink href="/imports/pending">Pending approval</ButtonLink>
            <ButtonLink href="/imports" variant="primary">
              Add source
            </ButtonLink>
          </>
        }
      />

      {error && <ErrorNote onRetry={() => void reload()}>{error}</ErrorNote>}
      {loading && !data && <Loading label="Loading servers" />}

      {data && servers.length === 0 && (
        <Empty title="No servers registered" action={<ButtonLink href="/imports" variant="primary">Add source</ButtonLink>}>
          Import an OpenAPI spec, a Postgres database, a GraphQL endpoint or an MCP server.
        </Empty>
      )}

      {servers.length > 0 && (
        <>
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <SearchInput label="Search servers" value={q} onChange={setQ} placeholder="Search id, name, endpoint, tag" className="w-full sm:w-72" />
            <Segmented
              label="Status"
              value={status}
              onChange={setStatus}
              options={[
                { value: "all", label: "All", count: servers.length },
                { value: "healthy", label: "Healthy", count: count("healthy") },
                { value: "attention", label: "Needs attention", count: count("attention") },
                { value: "unknown", label: "Not checked", count: count("unknown") },
              ]}
            />
            <select aria-label="Source type" value={source} onChange={(e) => setSource(e.target.value)} className="field h-8 w-auto py-0">
              <option value="all">All sources</option>
              {sources.map((s) => (
                <option key={s} value={s}>
                  {sourceLabel(s)}
                </option>
              ))}
            </select>
            <span className="ml-auto text-xs text-muted tabular">
              {rows.length} of {servers.length}
            </span>
          </div>

          {rows.length === 0 ? (
            <Empty title="No servers match these filters">
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => {
                  setQ("");
                  setStatus("all");
                  setSource("all");
                }}
              >
                Clear filters
              </button>
            </Empty>
          ) : (
            <Table>
              <thead>
                <tr>
                  <Th sort={sortOf("id")} onSort={() => toggleSort("id")}>
                    Server
                  </Th>
                  <Th sort={sortOf("source")} onSort={() => toggleSort("source")}>
                    Source
                  </Th>
                  <Th className="hidden md:table-cell">Connection</Th>
                  <Th sort={sortOf("status")} onSort={() => toggleSort("status")}>
                    Status
                  </Th>
                  <Th className="hidden lg:table-cell" sort={sortOf("checked")} onSort={() => toggleSort("checked")}>
                    Last check
                  </Th>
                  <Th>
                    <span className="sr-only">Actions</span>
                  </Th>
                </tr>
              </thead>
              <tbody>
                {rows.map((s) => (
                  <tr key={s.id} className="group hover:bg-panel-hover">
                    <Td>
                      <Link
                        href={`/servers/${encodeURIComponent(s.id)}`}
                        className="font-mono text-[0.8125rem] font-medium text-ink hover:text-accent"
                      >
                        {s.id}
                      </Link>
                      {s.name && s.name !== s.id && <span className="block max-w-[16rem] truncate text-xs text-muted">{s.name}</span>}
                    </Td>
                    <Td className="whitespace-nowrap text-muted">{sourceLabel(s.sourceType)}</Td>
                    <Td className="hidden max-w-[20rem] md:table-cell">
                      <span className="mr-2 font-mono text-2xs text-subtle">{s.transport.type}</span>
                      <span className="truncate font-mono text-xs text-muted" title={transportTarget(s)}>
                        {transportTarget(s)}
                      </span>
                    </Td>
                    <Td className="whitespace-nowrap">
                      <StatusDot
                        status={s.status}
                        connection={
                          s.metadata?.userCredential ? (connected[s.id] ? "connected" : "not_connected") : undefined
                        }
                      />
                      {s.approvalStatus && s.approvalStatus !== "approved" && (
                        <span className="ml-2">
                          <Badge tone={s.approvalStatus === "rejected" ? "danger" : "warning"}>
                            {s.approvalStatus === "rejected" ? "Rejected" : "Awaiting approval"}
                          </Badge>
                        </span>
                      )}
                    </Td>
                    <Td className="hidden whitespace-nowrap text-xs text-muted lg:table-cell">{relativeTime(s.lastCheckedAt)}</Td>
                    <Td className="whitespace-nowrap text-right">
                      <span className="inline-flex gap-3 text-xs">
                        {!!s.metadata?.userCredential && (
                          <button
                            type="button"
                            onClick={() => setConnecting(s.id)}
                            className={connected[s.id] ? "text-muted hover:text-ink" : "font-medium text-accent hover:underline"}
                          >
                            {connected[s.id] ? "Manage" : "Connect"}
                          </button>
                        )}
                        <Link href={`/playground?server=${encodeURIComponent(s.id)}`} className="text-muted hover:text-ink">
                          Run
                        </Link>
                        <Link href={`/servers/${encodeURIComponent(s.id)}/traces`} className="text-muted hover:text-ink">
                          Traces
                        </Link>
                      </span>
                    </Td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </>
      )}
      {connecting && (
        <ConnectDialog
          serverId={connecting}
          open
          onClose={() => setConnecting(null)}
          onChanged={(ok) => setConnected((c) => ({ ...c, [connecting]: ok }))}
        />
      )}
    </div>
  );
}

function matchStatus(s: ServerRow, f: StatusFilter): boolean {
  if (f === "all") return true;
  if (f === "attention") return s.status === "degraded" || s.status === "down";
  if (f === "unknown") return !s.status || s.status === "unknown";
  return s.status === f;
}
