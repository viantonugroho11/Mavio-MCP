"use client";

import type React from "react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { getMyCredential, listServers, type ServerRow } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { sourceLabel, transportTarget } from "@/lib/format";
import { ConnectDialog } from "@/components/connect-dialog";
import { Badge, Button, ButtonLink, Empty, ErrorNote, Loading, PageHeader, SearchInput, Tabs } from "@/components/ui";

type Tab = "all" | "connected" | "available";

export default function ServersPage(): React.JSX.Element {
  const { data, error, loading, reload } = useAsync(() => listServers(), []);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<Tab>("all");
  const [source, setSource] = useState("all");
  const [connected, setConnected] = useState<Record<string, boolean>>({});
  const [connecting, setConnecting] = useState<string | null>(null);

  const servers = useMemo(() => data ?? [], [data]);

  // Servers that need the user's own credentials: has this user connected them yet?
  useEffect(() => {
    const needing = (data ?? []).filter((s) => s.metadata?.userCredential);
    if (!needing.length) return;
    void Promise.all(
      needing.map(async (s) => [s.id, (await getMyCredential(s.id).catch(() => null))?.configured ?? false] as const),
    ).then((entries) => setConnected(Object.fromEntries(entries)));
  }, [data]);

  const available = (s: ServerRow): boolean => Boolean(s.metadata?.userCredential) && !connected[s.id];
  const sources = useMemo(() => Array.from(new Set(servers.map((s) => s.sourceType))).sort(), [servers]);

  const rows = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return servers
      .filter(
        (s) =>
          (tab === "all" || (tab === "available") === available(s)) &&
          (source === "all" || s.sourceType === source) &&
          (!needle ||
            `${s.id} ${s.name} ${transportTarget(s)} ${(s.tags ?? []).join(" ")}`.toLowerCase().includes(needle)),
      )
      .sort((a, b) => a.id.localeCompare(b.id));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [servers, q, tab, source, connected]);

  const nAvailable = servers.filter(available).length;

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
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3 border-b border-rule">
            <Tabs
              label="Servers"
              value={tab}
              onChange={setTab}
              tabs={[
                { value: "all", label: "All", count: servers.length },
                { value: "connected", label: "Connected", count: servers.length - nAvailable },
                { value: "available", label: "Available", count: nAvailable },
              ]}
            />
            <div className="flex items-center gap-2 pb-2">
              <SearchInput label="Search servers" value={q} onChange={setQ} placeholder="Search" className="w-44 sm:w-56" />
              <select aria-label="Source type" value={source} onChange={(e) => setSource(e.target.value)} className="field h-8 w-auto py-0">
                <option value="all">All sources</option>
                {sources.map((s) => (
                  <option key={s} value={s}>
                    {sourceLabel(s)}
                  </option>
                ))}
              </select>
            </div>
          </div>

          {rows.length === 0 ? (
            <Empty title="No servers match">
              <button
                type="button"
                className="text-accent hover:underline"
                onClick={() => {
                  setQ("");
                  setTab("all");
                  setSource("all");
                }}
              >
                Clear filters
              </button>
            </Empty>
          ) : (
            <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
              {rows.map((s) => (
                <ServerCard
                  key={s.id}
                  s={s}
                  needsConnect={available(s)}
                  perUser={Boolean(s.metadata?.userCredential)}
                  onConnect={() => setConnecting(s.id)}
                />
              ))}
            </ul>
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

function ServerCard({
  s,
  needsConnect,
  perUser,
  onConnect,
}: {
  s: ServerRow;
  needsConnect: boolean;
  perUser: boolean;
  onConnect: () => void;
}): React.JSX.Element {
  const approval = s.approvalStatus && s.approvalStatus !== "approved" ? s.approvalStatus : null;
  return (
    <li className="group relative flex items-center gap-3 rounded-lg border border-rule bg-panel px-4 py-3.5 transition-colors hover:border-rule-strong hover:bg-panel-hover">
      <span
        aria-hidden="true"
        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-md border border-rule bg-raised font-mono text-sm uppercase text-muted"
      >
        {s.id.slice(0, 1)}
      </span>
      <div className="min-w-0 flex-1">
        <Link
          href={`/servers/${encodeURIComponent(s.id)}`}
          className="block truncate text-sm font-medium text-ink after:absolute after:inset-0 after:content-['']"
        >
          {s.id}
        </Link>
        <p className="truncate text-xs text-muted" title={transportTarget(s)}>
          {sourceLabel(s.sourceType)} · {s.transport.type}
          {s.version && /^\d/.test(s.version) ? ` · v${s.version}` : ""}
        </p>
      </div>
      <div className="relative z-10 shrink-0">
        {approval ? (
          <Badge tone={approval === "rejected" ? "danger" : "warning"}>
            {approval === "rejected" ? "Rejected" : "Awaiting approval"}
          </Badge>
        ) : needsConnect ? (
          <Button onClick={onConnect}>Connect</Button>
        ) : (
          <Pill status={s.status} perUser={perUser} />
        )}
      </div>
    </li>
  );
}

function Pill({ status, perUser }: { status: ServerRow["status"]; perUser: boolean }): React.JSX.Element {
  if (status === "down") return <Badge tone="danger">Down</Badge>;
  if (status === "degraded") return <Badge tone="warning">Degraded</Badge>;
  if (status === "healthy" || perUser) return <Badge tone="success">Connected</Badge>;
  return <Badge>Not checked</Badge>;
}
