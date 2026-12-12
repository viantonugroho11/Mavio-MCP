"use client";

import type React from "react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { listServers, listTraces, type TraceFailStage } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { FAIL_STAGE_LABEL, TONE_TEXT, dateTime, latencyTone, relativeTime } from "@/lib/format";
import { Badge, Button, Empty, ErrorNote, Loading, Segmented, Table, Td, Th } from "./ui";

const STAGES: Array<{ value: "" | TraceFailStage; label: string }> = [
  { value: "", label: "All" },
  { value: "any", label: "Any failure" },
  { value: "transform_request", label: FAIL_STAGE_LABEL.transform_request! },
  { value: "backend", label: FAIL_STAGE_LABEL.backend! },
  { value: "transform_response", label: FAIL_STAGE_LABEL.transform_response! },
  { value: "schema_validate", label: FAIL_STAGE_LABEL.schema_validate! },
];

const LIMIT = 200;

/**
 * Trace table with filters held in the URL, so a filtered view can be shared.
 * With `serverId` it is scoped to one server; without, it covers all servers.
 */
export function TraceList({ serverId }: { serverId?: string }): React.JSX.Element {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const failStage = (params.get("failStage") ?? "") as "" | TraceFailStage;
  const tool = params.get("tool") ?? "";
  const server = serverId ?? params.get("server") ?? "";

  const traces = useAsync(
    () => listTraces({ server: server || undefined, failStage: failStage || undefined, tool: tool || undefined, limit: LIMIT }),
    [server, failStage, tool],
  );
  const servers = useAsync(async () => (serverId ? [] : (await listServers()).map((s) => s.id)), [serverId]);

  const set = (patch: Record<string, string>): void => {
    const q = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(patch)) {
      if (v) q.set(k, v);
      else q.delete(k);
    }
    const qs = q.toString();
    router.replace(`${pathname}${qs ? `?${qs}` : ""}`);
  };

  const list = traces.data ?? [];
  const tools = Array.from(new Set(list.map((t) => t.toolName).concat(tool ? [tool] : []))).sort();
  const failed = list.filter((t) => t.failStage).length;

  return (
    <div>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <Segmented label="Failure stage" value={failStage} onChange={(v) => set({ failStage: v })} options={STAGES} />
        {!serverId && (
          <select aria-label="Server" value={server} onChange={(e) => set({ server: e.target.value })} className="field h-8 w-auto py-0">
            <option value="">All servers</option>
            {(servers.data ?? []).map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        )}
        <select aria-label="Tool" value={tool} onChange={(e) => set({ tool: e.target.value })} className="field h-8 w-auto py-0">
          <option value="">All tools</option>
          {tools.map((t) => (
            <option key={t} value={t}>
              {t}
            </option>
          ))}
        </select>
        <Button size="sm" variant="ghost" onClick={() => void traces.reload()} loading={traces.loading && !!traces.data}>
          Refresh
        </Button>
        {traces.data && (
          <span className="tabular ml-auto text-xs text-muted">
            {list.length}
            {list.length === LIMIT ? "+" : ""} calls · {failed} failed
          </span>
        )}
      </div>

      {traces.error ? (
        <ErrorNote onRetry={() => void traces.reload()}>{traces.error}</ErrorNote>
      ) : traces.loading && !traces.data ? (
        <Loading label="Loading traces" />
      ) : list.length === 0 ? (
        <Empty title={failStage || tool ? "No traces match these filters" : "No traces captured yet"}>
          {failStage || tool ? (
            <button type="button" className="text-accent hover:underline" onClick={() => set({ failStage: "", tool: "" })}>
              Clear filters
            </button>
          ) : (
            <>
              Tracing is opt-in per server. Set <code className="font-mono text-xs">metadata.trace.enabled = true</code> on a
              server to record its calls.
            </>
          )}
        </Empty>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Tool</Th>
              {!serverId && <Th>Server</Th>}
              <Th>Result</Th>
              <Th className="text-right">Latency</Th>
              <Th className="hidden md:table-cell">Principal</Th>
              <Th className="text-right">Time</Th>
            </tr>
          </thead>
          <tbody>
            {list.map((t) => (
              <tr key={t.id} className="hover:bg-panel-hover">
                <Td>
                  <Link
                    href={`/servers/${encodeURIComponent(t.serverId)}/traces/${encodeURIComponent(t.id)}`}
                    className="font-mono text-[0.8125rem] text-ink hover:text-accent"
                  >
                    {t.toolName}
                  </Link>
                </Td>
                {!serverId && (
                  <Td>
                    <Link href={`/servers/${encodeURIComponent(t.serverId)}`} className="font-mono text-xs text-muted hover:text-ink">
                      {t.serverId}
                    </Link>
                  </Td>
                )}
                <Td>
                  {t.failStage ? (
                    <Badge tone="danger">{FAIL_STAGE_LABEL[t.failStage] ?? t.failStage}</Badge>
                  ) : (
                    <Badge tone="success">OK</Badge>
                  )}
                </Td>
                <Td className={`tabular text-right font-mono text-xs ${TONE_TEXT[latencyTone(t.latencyMs)]}`}>{t.latencyMs} ms</Td>
                <Td className="hidden max-w-[12rem] truncate font-mono text-xs text-muted md:table-cell">{t.principalId ?? "anonymous"}</Td>
                <Td className="whitespace-nowrap text-right text-xs text-muted">
                  <span title={dateTime(t.timestamp)}>{relativeTime(t.timestamp)}</span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}
    </div>
  );
}
