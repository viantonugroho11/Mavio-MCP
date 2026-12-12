"use client";

import type React from "react";
import { Fragment, useState } from "react";
import { listAudit } from "@/lib/api";
import { useAsync } from "@/lib/use-async";
import { dateTime, relativeTime } from "@/lib/format";
import { Badge, Button, CodeBlock, Empty, ErrorNote, Loading, PageHeader, Segmented, Table, Td, Th } from "@/components/ui";

type Range = "1h" | "24h" | "7d" | "all";
const RANGE_MS: Record<Range, number | null> = { "1h": 3_600_000, "24h": 86_400_000, "7d": 604_800_000, all: null };
const LIMIT = 200;
const OK_OUTCOMES = new Set(["ok", "minted", "refreshed"]);
const BAD_OUTCOMES = new Set(["error", "denied", "auth_failed"]);

function compact(r: Record<string, unknown>): string {
  return Object.entries(r)
    .filter(([, v]) => v !== undefined && v !== null && v !== "")
    .map(([k, v]) => `${k}=${typeof v === "object" ? JSON.stringify(v) : String(v)}`)
    .join(" ");
}

export default function AuditPage(): React.JSX.Element {
  const [range, setRange] = useState<Range>("24h");
  const [draft, setDraft] = useState({ actor: "", action: "", outcome: "" });
  const [applied, setApplied] = useState(draft);
  const [open, setOpen] = useState<string | null>(null);

  const { data, error, loading, reload } = useAsync(() => {
    const ms = RANGE_MS[range];
    return listAudit({
      actor: applied.actor || undefined,
      action: applied.action || undefined,
      outcome: applied.outcome || undefined,
      since: ms ? new Date(Date.now() - ms).toISOString() : undefined,
      limit: LIMIT,
    });
  }, [range, applied]);

  const rows = data ?? [];
  const filtered = applied.actor || applied.action || applied.outcome;

  return (
    <div>
      <PageHeader title="Audit log" description="Administrative and access events recorded by the server, newest first." />

      <form
        className="mb-3 flex flex-wrap items-center gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          setApplied(draft);
        }}
      >
        <Segmented
          label="Time range"
          value={range}
          onChange={setRange}
          options={[
            { value: "1h", label: "1h" },
            { value: "24h", label: "24h" },
            { value: "7d", label: "7d" },
            { value: "all", label: "All" },
          ]}
        />
        <input aria-label="Actor" value={draft.actor} onChange={(e) => setDraft({ ...draft, actor: e.target.value })} placeholder="Actor id" className="field-mono h-8 w-40 py-0" />
        <input aria-label="Action" value={draft.action} onChange={(e) => setDraft({ ...draft, action: e.target.value })} placeholder="Action" className="field-mono h-8 w-44 py-0" />
        <select aria-label="Outcome" value={draft.outcome} onChange={(e) => setDraft({ ...draft, outcome: e.target.value })} className="field h-8 w-auto py-0">
          <option value="">Any outcome</option>
          <option value="ok">ok</option>
          <option value="error">error</option>
          <option value="denied">denied</option>
          <option value="auth_failed">auth_failed</option>
        </select>
        <Button type="submit" size="sm">
          Apply
        </Button>
        {filtered && (
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              const empty = { actor: "", action: "", outcome: "" };
              setDraft(empty);
              setApplied(empty);
            }}
          >
            Clear
          </Button>
        )}
        <Button size="sm" variant="ghost" onClick={() => void reload()}>
          Refresh
        </Button>
        {data && (
          <span className="tabular ml-auto text-xs text-muted">
            {rows.length}
            {rows.length === LIMIT ? "+" : ""} events
          </span>
        )}
      </form>

      {error ? (
        <ErrorNote onRetry={() => void reload()}>{error}</ErrorNote>
      ) : loading && !data ? (
        <Loading label="Loading audit log" />
      ) : rows.length === 0 ? (
        <Empty title="No events in this range">{filtered ? "Try clearing the filters." : "Try a wider time range."}</Empty>
      ) : (
        <Table>
          <thead>
            <tr>
              <Th>Time</Th>
              <Th>Actor</Th>
              <Th>Action</Th>
              <Th className="hidden lg:table-cell">Resource</Th>
              <Th>Outcome</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const isOpen = open === r.id;
              const tone = OK_OUTCOMES.has(r.outcome) ? "success" : BAD_OUTCOMES.has(r.outcome) ? "danger" : "warning";
              return (
                <Fragment key={r.id}>
                  <tr
                    className={`cursor-pointer ${isOpen ? "bg-raised" : "hover:bg-panel-hover"}`}
                    onClick={() => setOpen(isOpen ? null : r.id)}
                  >
                    <Td className="whitespace-nowrap text-xs text-muted">
                      <button
                        type="button"
                        aria-expanded={isOpen}
                        className="text-left hover:text-ink"
                        title={dateTime(r.at)}
                        onClick={(e) => {
                          e.stopPropagation();
                          setOpen(isOpen ? null : r.id);
                        }}
                      >
                        {relativeTime(r.at)}
                      </button>
                    </Td>
                    <Td className="max-w-[12rem] truncate font-mono text-xs">{r.actorId ?? <span className="text-subtle">system</span>}</Td>
                    <Td className="font-mono text-xs text-ink">{r.action}</Td>
                    <Td className="hidden max-w-[22rem] truncate font-mono text-xs text-muted lg:table-cell">{compact(r.resource)}</Td>
                    <Td>
                      <Badge tone={tone}>{r.outcome}</Badge>
                    </Td>
                  </tr>
                  {isOpen && (
                    <tr>
                      <td colSpan={5} className="border-b border-rule bg-ground px-3 py-3">
                        <div className="grid gap-3 lg:grid-cols-2">
                          <CodeBlock value={r.resource} title="Resource" maxHeight="max-h-56" />
                          <CodeBlock value={r.metadata} title="Metadata" maxHeight="max-h-56" />
                        </div>
                        <p className="mt-2 text-xs text-muted">
                          {dateTime(r.at)} · actor type {r.actorType ?? "n/a"} · ip {r.ip ?? "n/a"} · id{" "}
                          <span className="font-mono">{r.id}</span>
                        </p>
                      </td>
                    </tr>
                  )}
                </Fragment>
              );
            })}
          </tbody>
        </Table>
      )}
    </div>
  );
}
