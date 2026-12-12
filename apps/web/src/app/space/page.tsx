"use client";

import type React from "react";
import Link from "next/link";
import { useState } from "react";
import { describeScope, listMyGrants, revokeMyGrant, type MyGrant } from "@/lib/space-api";
import { describeError, useAsync } from "@/lib/use-async";
import { dateTime } from "@/lib/format";
import { Badge, Button, ConfirmDialog, Empty, ErrorNote, Loading, PageHeader } from "@/components/ui";

/** Apps the signed-in user has allowed to act for them. */
export default function MyGrantsPage(): React.JSX.Element {
  const { data, error, loading, reload } = useAsync(async () => (await listMyGrants()).grants, []);
  const [target, setTarget] = useState<MyGrant | null>(null);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);

  async function revoke(): Promise<void> {
    if (!target) return;
    setBusy(true);
    setActionError(null);
    try {
      await revokeMyGrant(target.id);
      setTarget(null);
      await reload();
    } catch (e) {
      setActionError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  const grants = data ?? [];

  return (
    <div>
      <PageHeader
        title="My grants"
        description="Apps you allowed to use Mavio tools on your behalf. Remove access at any time."
        actions={
          <Link href="/space/apps" className="text-sm text-muted hover:text-ink">
            Apps you build
          </Link>
        }
      />
      {actionError && (
        <div className="mb-4">
          <ErrorNote>{actionError}</ErrorNote>
        </div>
      )}
      {error && <ErrorNote onRetry={() => void reload()}>{error}</ErrorNote>}
      {loading && !data && <Loading label="Loading grants" />}
      {data && grants.length === 0 && <Empty title="You have not allowed any apps">When an app asks for access and you allow it, it shows up here.</Empty>}

      {grants.length > 0 && (
        <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-panel">
          {grants.map((g) => (
            <li key={g.id} className="flex flex-wrap items-start justify-between gap-4 px-4 py-3.5">
              <div className="min-w-0">
                <p className="flex items-center gap-2 text-sm font-medium text-ink">
                  {g.app?.name ?? g.appId}
                  {g.app?.status === "suspended" && <Badge tone="warning">Suspended by admin</Badge>}
                </p>
                <p className="mt-0.5 text-xs text-muted">Allowed {dateTime(g.grantedAt)}</p>
                <ul className="mt-2 space-y-0.5 text-sm">
                  {g.scopes.map((s) => (
                    <li key={s} className={s === "effect:destructive" ? "text-danger" : "text-muted"}>
                      {describeScope(s)}
                    </li>
                  ))}
                </ul>
              </div>
              <Button variant="danger" size="sm" onClick={() => setTarget(g)}>
                Remove access
              </Button>
            </li>
          ))}
        </ul>
      )}

      <ConfirmDialog
        open={target !== null}
        onClose={() => setTarget(null)}
        title={`Remove access for ${target?.app?.name ?? "this app"}?`}
        body="It stops working for you until you allow it again."
        confirmLabel="Remove access"
        danger
        busy={busy}
        onConfirm={() => void revoke()}
      />
    </div>
  );
}
