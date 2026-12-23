"use client";

import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { useParams } from "next/navigation";
import { diffSnapshots, listSnapshots, type CapabilityDiff, type Snapshot } from "@/lib/api";
import { describeError, useAsync } from "@/lib/use-async";
import { dateTime } from "@/lib/format";
import { Button, ButtonLink, Empty, ErrorNote, Field, Loading, PageHeader, Panel } from "@/components/ui";

export default function CapabilityHistoryPage(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const snaps = useAsync(() => listSnapshots(id), [id]);
  const [a, setA] = useState("");
  const [b, setB] = useState("");
  const [diff, setDiff] = useState<CapabilityDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const list = useMemo(() => snaps.data ?? [], [snaps.data]);

  // Default: compare the previous snapshot (A, before) with the latest (B, after).
  useEffect(() => {
    if (list.length >= 2) {
      setB(list[0]!.id);
      setA(list[1]!.id);
    }
  }, [list]);

  const compare = async (): Promise<void> => {
    if (!a || !b) return;
    setBusy(true);
    setError(null);
    try {
      setDiff(await diffSnapshots(id, a, b));
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <PageHeader
        title="Capability history"
        meta={<span className="font-mono">{id}</span>}
        description="Mavio snapshots a server's tools each time it reads them. Compare two snapshots to see what changed."
        actions={<ButtonLink href={`/servers/${encodeURIComponent(id)}`}>Server</ButtonLink>}
      />

      {snaps.loading && <Loading label="Loading snapshots" />}
      {snaps.error && <ErrorNote onRetry={() => void snaps.reload()}>{snaps.error}</ErrorNote>}
      {snaps.data && list.length < 2 && (
        <Empty title={list.length === 0 ? "No snapshots yet" : "Only one snapshot"}>
          A comparison needs at least two snapshots. A new one is taken when the server&apos;s capabilities change.
        </Empty>
      )}

      {list.length >= 2 && (
        <>
          <Panel className="grid items-end gap-4 p-4 sm:grid-cols-[1fr_1fr_auto]">
            <SnapshotSelect label="Before" value={a} onChange={setA} snaps={list} />
            <SnapshotSelect label="After" value={b} onChange={setB} snaps={list} />
            <Button variant="primary" onClick={() => void compare()} disabled={!a || !b || a === b} loading={busy}>
              Compare
            </Button>
          </Panel>
          {a && a === b && <p className="mt-2 text-xs text-warning">Choose two different snapshots.</p>}
          {error && (
            <div className="mt-4">
              <ErrorNote>{error}</ErrorNote>
            </div>
          )}

          {diff && (
            <div className="mt-6">
              <div className="grid gap-4 md:grid-cols-3">
                <DiffColumn title="Added" tone="text-success" items={diff.added} />
                <DiffColumn title="Changed" tone="text-warning" items={diff.changed} />
                <DiffColumn title="Removed" tone="text-danger" items={diff.removed} />
              </div>
              <p className="mt-3 text-sm text-muted tabular">{diff.unchanged} tools unchanged.</p>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function SnapshotSelect({
  label,
  value,
  onChange,
  snaps,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  snaps: Snapshot[];
}): React.JSX.Element {
  return (
    <Field label={label}>
      <select value={value} onChange={(e) => onChange(e.target.value)} className="field-mono">
        <option value="">Choose a snapshot</option>
        {snaps.map((s) => (
          <option key={s.id} value={s.id}>
            {dateTime(s.takenAt)} · {s.version} · {s.capabilities.tools?.length ?? 0} tools
          </option>
        ))}
      </select>
    </Field>
  );
}

function DiffColumn({ title, tone, items }: { title: string; tone: string; items: Array<{ name: string }> }): React.JSX.Element {
  return (
    <Panel>
      <h3 className={`border-b border-rule px-4 py-2 text-xs font-semibold ${tone}`}>
        {title} <span className="tabular font-normal text-subtle">{items.length}</span>
      </h3>
      <ul className="divide-y divide-rule">
        {items.length === 0 && <li className="px-4 py-2 text-xs text-muted">None</li>}
        {items.map((i) => (
          <li key={i.name} className="px-4 py-2 font-mono text-xs">
            {i.name}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
