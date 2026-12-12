"use client";

import type React from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { getTrace, type TraceRecord } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { FAIL_STAGE_LABEL, dateTime } from "@/lib/format";
import { Badge, CodeBlock, ErrorNote, Loading, Meta, Panel, Section } from "@/components/ui";
import { ReplayButton } from "./replay-button";

export default function TraceDetailPage(): React.JSX.Element {
  const { id, traceId } = useParams<{ id: string; traceId: string }>();
  const { data: trace, error, loading, reload } = useAsync(() => getTrace(traceId), [traceId]);

  if (loading && !trace) return <Loading label="Loading trace" />;
  if (error || !trace) {
    return (
      <div className="space-y-4">
        <ErrorNote onRetry={() => void reload()}>{error ?? "Trace not found."}</ErrorNote>
        <Link href={`/servers/${encodeURIComponent(id)}/traces`} className="text-sm text-accent hover:underline">
          Back to traces
        </Link>
      </div>
    );
  }

  const fail = trace.failStage;
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-mono text-xl font-semibold tracking-tight">{trace.toolName}</h1>
            {fail ? <Badge tone="danger">Failed: {FAIL_STAGE_LABEL[fail] ?? fail}</Badge> : <Badge tone="success">OK</Badge>}
          </div>
          <p className="mt-1 text-sm text-muted">
            <Link href={`/servers/${encodeURIComponent(trace.serverId)}`} className="font-mono hover:text-ink">
              {trace.serverId}
            </Link>{" "}
            · {dateTime(trace.timestamp)} · <span className="tabular">{trace.latencyMs} ms</span>
          </p>
        </div>
        <ReplayButton traceId={traceId} />
      </header>

      <Panel className="p-5">
        <Meta
          items={[
            ["Trace id", <span key="t" className="break-all font-mono text-xs">{trace.id}</span>],
            ["Principal", <span key="p" className="font-mono text-xs">{trace.principalId ?? "anonymous"}</span>],
            ["Workspace", <span key="w" className="font-mono text-xs">{trace.workspaceId}</span>],
            !!trace.nodeId && ["Node", <span key="n" className="font-mono text-xs">{trace.nodeId}</span>],
          ]}
        />
      </Panel>

      <Section title="Timeline">
        <Timeline trace={trace} />
      </Section>

      <Section title="Payloads at each hop">
        <div className="grid gap-4 lg:grid-cols-2">
          <Hop title="1. Client request" failed={fail === "transform_request"} data={trace.clientRequest} />
          <Hop title="2. Backend request (after transform)" failed={fail === "transform_request"} data={trace.backendRequest} />
          <Hop title="3. Backend response" failed={fail === "backend" || fail === "transform_response"} data={trace.backendResponse} />
          <Hop title="4. Client response" failed={fail === "schema_validate"} data={trace.clientResponse} />
        </div>
      </Section>

      {trace.schemaDiff && (
        <Section title="Schema drift">
          <CodeBlock value={trace.schemaDiff} title="Response did not match the declared output schema" tone="danger" />
        </Section>
      )}
    </div>
  );
}

function Hop({ title, failed, data }: { title: string; failed: boolean; data: unknown }): React.JSX.Element {
  return (
    <CodeBlock
      value={data}
      title={
        <>
          {title}
          {failed && <span className="ml-2 font-medium">failed here</span>}
        </>
      }
      tone={failed ? "danger" : undefined}
      maxHeight="max-h-72"
    />
  );
}

/** Waterfall: each hop's bar starts at its offset from the first hop and is as wide as its duration. */
function Timeline({ trace }: { trace: TraceRecord }): React.JSX.Element {
  const hops = trace.hops ?? [];
  if (hops.length === 0) {
    return <p className="text-sm text-muted">No hop timings: the call failed before it was dispatched.</p>;
  }
  const t0 = Math.min(...hops.map((h) => new Date(h.startedAt).getTime()));
  const end = Math.max(...hops.map((h) => new Date(h.startedAt).getTime() + h.durationMs), t0 + 1);
  const span = end - t0;
  return (
    <Panel className="p-4">
      <ol className="space-y-2">
        {hops.map((h, i) => {
          const start = new Date(h.startedAt).getTime() - t0;
          const left = (start / span) * 100;
          const width = Math.max((h.durationMs / span) * 100, 0.75);
          const err = h.outcome === "error";
          return (
            <li key={i} className="grid grid-cols-[9rem_minmax(0,1fr)_4.5rem] items-center gap-3 text-xs">
              <span className={`truncate font-mono ${err ? "text-danger" : "text-ink"}`}>{h.stage}</span>
              <span className="relative h-2 rounded-sm bg-raised" aria-hidden="true">
                <span
                  className={`absolute inset-y-0 rounded-sm ${err ? "bg-danger" : "bg-accent"}`}
                  style={{ left: `${left}%`, width: `${width}%` }}
                />
              </span>
              <span className="tabular text-right font-mono text-muted">
                {h.durationMs} ms<span className="sr-only">, {h.outcome}</span>
              </span>
            </li>
          );
        })}
      </ol>
      <p className="mt-3 text-right text-2xs text-subtle tabular">0 to {span} ms</p>
    </Panel>
  );
}
