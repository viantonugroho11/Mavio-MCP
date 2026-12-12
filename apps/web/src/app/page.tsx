"use client";

import type React from "react";
import Link from "next/link";
import {
  apiUrl,
  getCapabilities,
  getReadiness,
  listPendingImports,
  listRuns,
  listServers,
  listTraces,
  type Readiness,
  type ServerRow,
} from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { FAIL_STAGE_LABEL, TONE_TEXT, latencyTone, relativeTime, sourceLabel } from "@/lib/format";
import {
  Badge,
  ButtonLink,
  CopyButton,
  Empty,
  ErrorNote,
  Loading,
  Panel,
  Section,
  Stat,
  StatusDot,
  Table,
  Td,
  Th,
} from "@/components/ui";

const TRACE_SAMPLE = 100;

export default function OverviewPage(): React.JSX.Element {
  const servers = useAsync(() => listServers(), []);
  const traces = useAsync(() => listTraces({ limit: TRACE_SAMPLE }), []);
  const runs = useAsync(() => listRuns(), []);
  const ready = useAsync(() => getReadiness(), []);
  const pendingQ = useAsync(() => listPendingImports(), []);
  const tools = useAsync(async () => {
    const list = servers.data;
    if (!list) return undefined;
    const caps = await Promise.allSettled(list.map((s) => getCapabilities(s.id)));
    let n = 0;
    let failed = 0;
    for (const c of caps) {
      if (c.status === "fulfilled") n += c.value.tools?.length ?? 0;
      else failed += 1;
    }
    return { n, failed };
  }, [servers.data]);

  const endpoint = `${apiUrl()}/mcp`;

  if (servers.loading && !servers.data) return <Loading label="Loading overview" />;

  const list = servers.data ?? [];
  const healthy = list.filter((s) => s.status === "healthy").length;
  const attention = list.filter((s) => s.status === "degraded" || s.status === "down");
  const pending = pendingQ.data ?? list.filter((s) => s.approvalStatus === "pending");
  const traceList = traces.data ?? [];
  const failedTraces = traceList.filter((t) => t.failStage);
  const errorRate = traceList.length ? Math.round((failedTraces.length / traceList.length) * 1000) / 10 : null;

  return (
    <div className="space-y-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold tracking-tight">Overview</h1>
          <p className="mt-1 text-sm text-muted">Agents connect to one endpoint. Mavio routes each call to a registered server.</p>
        </div>
        <div className="flex items-center gap-1 rounded border border-rule bg-panel py-1 pl-3 pr-1">
          <span className="text-xs text-muted">MCP endpoint</span>
          <code className="ml-2 font-mono text-xs text-ink">{endpoint}</code>
          <CopyButton text={endpoint} />
        </div>
      </header>

      {servers.error && <ErrorNote onRetry={() => void servers.reload()}>{servers.error}</ErrorNote>}

      {!servers.error && list.length === 0 ? (
        <Empty
          title="No servers registered yet"
          action={<ButtonLink href="/imports" variant="primary">Add a source</ButtonLink>}
        >
          Point Mavio at an OpenAPI spec, a Postgres database, a GraphQL endpoint or an existing MCP server. Its
          operations become tools your agents can call.
        </Empty>
      ) : (
        <>
          <Panel className="grid grid-cols-2 divide-rule sm:grid-cols-4 sm:divide-x [&>*:nth-child(-n+2)]:border-b [&>*:nth-child(-n+2)]:border-rule sm:[&>*:nth-child(-n+2)]:border-b-0">
            <Stat label="Servers" value={list.length} sub={`${healthy} healthy`} href="/servers" />
            <Stat
              label="Tools available"
              value={tools.loading || servers.loading ? "…" : (tools.data?.n ?? "n/a")}
              sub={tools.data?.failed ? `${tools.data.failed} server(s) unreadable` : "across all servers"}
              href="/tools"
            />
            <Stat
              label="Error rate"
              value={errorRate === null ? "n/a" : `${errorRate}%`}
              sub={traceList.length ? `last ${traceList.length} traced calls` : traces.error ? "traces unavailable" : "no traced calls"}
              href="/traces?failStage=any"
            />
            <Stat
              label="Pending approval"
              value={pending.length}
              sub={pending.length ? "imports waiting" : "nothing waiting"}
              href="/imports/pending"
            />
          </Panel>

          <NeedsAttention attention={attention} pending={pending} failed={failedTraces.length} ready={ready.data} readyError={ready.error} />

          <div className="grid gap-8 xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]">
            <Section
              title="Recent calls"
              actions={
                <Link href="/traces" className="text-xs text-muted hover:text-ink">
                  All traces
                </Link>
              }
            >
              {traces.loading ? (
                <Loading label="Loading traces" />
              ) : traces.error ? (
                <ErrorNote onRetry={() => void traces.reload()}>{traces.error}</ErrorNote>
              ) : traceList.length === 0 ? (
                <Empty title="No traced calls yet">
                  Tracing is per server. Set <code className="font-mono text-xs">metadata.trace.enabled = true</code> on a
                  server to capture its calls.
                </Empty>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <Th>Tool</Th>
                      <Th>Result</Th>
                      <Th className="text-right">Latency</Th>
                      <Th className="text-right">When</Th>
                    </tr>
                  </thead>
                  <tbody>
                    {traceList.slice(0, 8).map((t) => (
                      <tr key={t.id} className="hover:bg-panel-hover">
                        <Td>
                          <Link
                            href={`/servers/${encodeURIComponent(t.serverId)}/traces/${encodeURIComponent(t.id)}`}
                            className="font-mono text-[0.8125rem] text-ink hover:text-accent"
                          >
                            <span className="text-muted">{t.serverId}.</span>
                            {t.toolName}
                          </Link>
                        </Td>
                        <Td>
                          {t.failStage ? (
                            <Badge tone="danger">{FAIL_STAGE_LABEL[t.failStage] ?? t.failStage}</Badge>
                          ) : (
                            <Badge tone="success">OK</Badge>
                          )}
                        </Td>
                        <Td className={`tabular text-right font-mono text-xs ${TONE_TEXT[latencyTone(t.latencyMs)]}`}>{t.latencyMs} ms</Td>
                        <Td className="whitespace-nowrap text-right text-xs text-muted">{relativeTime(t.timestamp)}</Td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </Section>

            <Section
              title="Server health"
              count={list.length}
              actions={
                <Link href="/servers" className="text-xs text-muted hover:text-ink">
                  Registry
                </Link>
              }
            >
              <Panel>
                <ul className="divide-y divide-rule">
                  {sortByHealth(list)
                    .slice(0, 8)
                    .map((s) => (
                      <li key={s.id}>
                        <Link
                          href={`/servers/${encodeURIComponent(s.id)}`}
                          className="flex items-center justify-between gap-3 px-4 py-2.5 hover:bg-panel-hover"
                        >
                          <span className="min-w-0">
                            <span className="block truncate font-mono text-[0.8125rem] text-ink">{s.id}</span>
                            <span className="block text-xs text-muted">
                              {sourceLabel(s.sourceType)} · checked {relativeTime(s.lastCheckedAt)}
                            </span>
                          </span>
                          <StatusDot status={s.status} />
                        </Link>
                      </li>
                    ))}
                </ul>
              </Panel>
            </Section>
          </div>

          <Section
            title="Latest playground runs"
            actions={
              <Link href="/playground/history" className="text-xs text-muted hover:text-ink">
                Run history
              </Link>
            }
          >
            {runs.error ? (
              <ErrorNote onRetry={() => void runs.reload()}>{runs.error}</ErrorNote>
            ) : runs.loading ? (
              <Loading />
            ) : (runs.data ?? []).length === 0 ? (
              <p className="text-sm text-muted">
                No runs yet. Try a tool in the <Link href="/playground" className="text-accent hover:underline">playground</Link>.
              </p>
            ) : (
              <Panel>
                <ul className="divide-y divide-rule">
                  {(runs.data ?? []).slice(0, 5).map((r) => (
                    <li key={r.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
                      <span className="flex min-w-0 items-center gap-2">
                        <span className={`lamp ${r.status === "ok" ? "lamp-on" : "lamp-off"}`} aria-hidden="true" />
                        <span className="sr-only">{r.status}</span>
                        <span className="truncate font-mono text-[0.8125rem]">
                          <span className="text-muted">{r.serverId}.</span>
                          {r.toolName}
                        </span>
                      </span>
                      <span className="tabular shrink-0 text-xs text-muted">
                        {r.latencyMs} ms · {relativeTime(r.invokedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Panel>
            )}
          </Section>
        </>
      )}
    </div>
  );
}

function sortByHealth(list: ServerRow[]): ServerRow[] {
  const rank: Record<string, number> = { down: 0, degraded: 1, unknown: 2, healthy: 3 };
  return [...list].sort((a, b) => (rank[a.status ?? "unknown"] ?? 2) - (rank[b.status ?? "unknown"] ?? 2) || a.id.localeCompare(b.id));
}

/** The one place on the page that asks for action. Hidden when there is nothing to do. */
function NeedsAttention({
  attention,
  pending,
  failed,
  ready,
  readyError,
}: {
  attention: ServerRow[];
  pending: ServerRow[];
  failed: number;
  ready: Readiness | undefined;
  readyError: string | null;
}): React.JSX.Element | null {
  const items: Array<{ key: string; text: React.ReactNode; href: string; action: string }> = [];
  if (ready && ready.status !== "ok") {
    const down = Object.entries(ready.checks)
      .filter(([, v]) => v !== "ok")
      .map(([k]) => k)
      .join(" and ");
    items.push({ key: "ready", text: <>Mavio is not ready: {down} check failed.</>, href: "/system", action: "View health" });
  }
  if (readyError) items.push({ key: "readyerr", text: <>Readiness check failed: {readyError}</>, href: "/system", action: "View health" });
  for (const s of attention) {
    items.push({
      key: s.id,
      text: (
        <>
          <span className="font-mono">{s.id}</span> is {s.status}.
        </>
      ),
      href: `/servers/${encodeURIComponent(s.id)}`,
      action: "Open server",
    });
  }
  if (pending.length) {
    items.push({
      key: "pending",
      text: <>{pending.length === 1 ? "1 import is" : `${pending.length} imports are`} waiting for approval.</>,
      href: "/imports/pending",
      action: "Review",
    });
  }
  if (failed) {
    items.push({
      key: "failed",
      text: <>{failed} of the recent traced calls failed.</>,
      href: "/traces?failStage=any",
      action: "Inspect",
    });
  }
  if (items.length === 0) return null;
  return (
    <Section title="Needs attention" count={items.length}>
      <div className="overflow-hidden rounded-lg border border-warning/30 bg-warning-muted/40">
        <ul className="divide-y divide-warning/20">
          {items.map((i) => (
            <li key={i.key} className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm">
              <span className="min-w-0 text-ink">{i.text}</span>
              <Link href={i.href} className="shrink-0 text-xs font-medium text-warning hover:underline">
                {i.action}
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </Section>
  );
}
