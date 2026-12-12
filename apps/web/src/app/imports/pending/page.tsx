"use client";

import type React from "react";
import { useState } from "react";
import { approveImport, listPendingImports, rejectImport, type ServerRow } from "@/lib/api";
import { describeError, useAsync } from "@/lib/use-async";
import { sourceLabel, transportTarget } from "@/lib/format";
import { Button, ButtonLink, Dialog, Empty, ErrorNote, Field, Loading, Notice, PageHeader, Table, Td, Th } from "@/components/ui";

export default function PendingImportsPage(): React.JSX.Element {
  const { data, error, loading, reload } = useAsync(() => listPendingImports(), []);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [rejecting, setRejecting] = useState<ServerRow | null>(null);
  const [reason, setReason] = useState("");

  const act = async (id: string, fn: () => Promise<void>, msg: string): Promise<void> => {
    setBusy(id);
    setActionError(null);
    setDone(null);
    try {
      await fn();
      setDone(msg);
      await reload();
    } catch (e) {
      setActionError(describeError(e));
    } finally {
      setBusy(null);
    }
  };

  const rows = data ?? [];

  return (
    <div>
      <PageHeader
        title="Pending approval"
        description="Imported sources stay unreachable for agents until an admin approves them."
        actions={<ButtonLink href="/imports">Add source</ButtonLink>}
      />
      <div className="mb-4 space-y-3 empty:hidden">
        {done && <Notice>{done}</Notice>}
        {actionError && <ErrorNote>{actionError}</ErrorNote>}
      </div>
      {error && <ErrorNote onRetry={() => void reload()}>{error}</ErrorNote>}
      {loading && !data && <Loading label="Loading queue" />}
      {data && rows.length === 0 && <Empty title="Nothing waiting">New imports show up here for review.</Empty>}

      {rows.length > 0 && (
        <Table>
          <thead>
            <tr>
              <Th>Server</Th>
              <Th>Source</Th>
              <Th className="hidden md:table-cell">Connection</Th>
              <Th>Submitted by</Th>
              <Th className="text-right">Decision</Th>
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => (
              <tr key={s.id}>
                <Td>
                  <span className="font-mono text-[0.8125rem] text-ink">{s.id}</span>
                  {s.name && s.name !== s.id && <span className="block text-xs text-muted">{s.name}</span>}
                </Td>
                <Td className="text-muted">{sourceLabel(s.sourceType)}</Td>
                <Td className="hidden max-w-[18rem] truncate font-mono text-xs text-muted md:table-cell">{transportTarget(s)}</Td>
                <Td className="font-mono text-xs text-muted">{s.submittedBy ?? "unknown"}</Td>
                <Td className="whitespace-nowrap text-right">
                  <span className="inline-flex gap-2">
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy === s.id}
                      onClick={() => {
                        setReason("");
                        setRejecting(s);
                      }}
                    >
                      Reject
                    </Button>
                    <Button
                      size="sm"
                      variant="primary"
                      loading={busy === s.id}
                      onClick={() => void act(s.id, () => approveImport(s.id), `Approved ${s.id}. Its tools are now callable.`)}
                    >
                      Approve
                    </Button>
                  </span>
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <Dialog
        open={rejecting !== null}
        onClose={() => setRejecting(null)}
        title={`Reject ${rejecting?.id ?? ""}`}
        footer={
          <>
            <Button onClick={() => setRejecting(null)}>Cancel</Button>
            <Button
              variant="danger"
              disabled={!reason.trim()}
              onClick={() => {
                const s = rejecting!;
                setRejecting(null);
                void act(s.id, () => rejectImport(s.id, reason.trim()), `Rejected ${s.id}.`);
              }}
            >
              Reject import
            </Button>
          </>
        }
      >
        <Field label="Reason" hint="Saved with the server record and shown on its page.">
          <textarea
            autoFocus
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            rows={3}
            className="field resize-y"
            placeholder="Spec points at a production host"
          />
        </Field>
      </Dialog>
    </div>
  );
}
