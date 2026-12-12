"use client";

import type React from "react";
import { useState } from "react";
import {
  addShare,
  decideAccessRequest,
  listAccessRequests,
  listShares,
  removeShare,
  setDelegation,
  setVisibility,
  type SpaceVisibility,
} from "@/lib/space-hosting-api";
import { describeError, useAsync } from "@/lib/use-async";
import { Badge, Button, ErrorNote, Loading, Panel, Section } from "@/components/ui";

const VISIBILITY_LABEL: Record<SpaceVisibility, string> = {
  private: "Only the owner and approvers",
  org: "Everyone in this workspace",
  users: "Only the emails listed below",
};

/** Owner controls for a hosted Space (ADR-034 slice 5). Shown to owners and approvers. */
export function HostingPanel({
  appId,
  initialVisibility,
  initialDelegated,
}: {
  appId: string;
  initialVisibility: SpaceVisibility;
  initialDelegated: boolean;
}): React.JSX.Element {
  const requests = useAsync(() => listAccessRequests(appId), [appId]);
  const sharesState = useAsync(() => listShares(appId), [appId]);
  const [visibility, setVis] = useState<SpaceVisibility>(initialVisibility);
  const [delegated, setDeleg] = useState(initialDelegated);
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const shares = sharesState.data?.shares ?? [];

  async function run(fn: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await Promise.all([requests.reload(), sharesState.reload()]);
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Section title="Hosting and sharing">
      <Panel className="space-y-5 p-5">
        {error && <ErrorNote>{error}</ErrorNote>}

        <div className="space-y-2">
          <p className="text-sm font-medium">Who can open this Space</p>
          <div className="flex flex-wrap gap-2">
            {(Object.keys(VISIBILITY_LABEL) as SpaceVisibility[]).map((v) => (
              <Button
                key={v}
                variant={visibility === v ? "primary" : "secondary"}
                size="sm"
                disabled={busy}
                onClick={() => run(async () => { await setVisibility(appId, v); setVis(v); })}
              >
                {v}
              </Button>
            ))}
          </div>
          <p className="text-xs text-muted">{VISIBILITY_LABEL[visibility]}</p>
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">Delegated access</p>
          <p className="text-xs text-muted">
            When on, viewers run the Space&apos;s actions with your connections. Raw tool calls are refused. The
            Space must declare at least one action.
          </p>
          <div className="flex items-center gap-3">
            <Badge tone={delegated ? "warning" : "neutral"}>{delegated ? "On" : "Off"}</Badge>
            <Button
              size="sm"
              disabled={busy}
              onClick={() => run(async () => { await setDelegation(appId, !delegated); setDeleg(!delegated); })}
            >
              {delegated ? "Turn off" : "Turn on"}
            </Button>
          </div>
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">Shared with (for &quot;only listed emails&quot;)</p>
          <form
            className="flex gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              const value = email.trim().toLowerCase();
              if (!value) return;
              void run(async () => {
                await addShare(appId, value);
                setEmail("");
              });
            }}
          >
            <input
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="person@example.com"
              aria-label="Email to share with"
              className="min-w-0 flex-1 rounded border border-rule bg-canvas px-2 py-1.5 text-sm"
            />
            <Button type="submit" size="sm" disabled={busy || !email.trim()}>
              Share
            </Button>
          </form>
          <ul className="space-y-1 text-sm">
            {shares.map((s) => (
              <li key={s} className="flex items-center justify-between gap-2">
                <span className="font-mono text-xs">{s}</span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy}
                  onClick={() => run(() => removeShare(appId, s))}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        </div>

        <div className="space-y-2">
          <p className="text-sm font-medium">Access requests</p>
          {requests.loading && !requests.data && <Loading label="Loading requests" />}
          {requests.error && <ErrorNote onRetry={() => void requests.reload()}>{requests.error}</ErrorNote>}
          {requests.data && requests.data.length === 0 && (
            <p className="text-xs text-muted">No requests yet.</p>
          )}
          <ul className="space-y-2">
            {(requests.data ?? []).map((r) => (
              <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 text-sm">
                <span className="font-mono text-xs">{r.requesterEmail}</span>
                <span className="flex items-center gap-2">
                  <Badge tone={r.status === "pending" ? "warning" : r.status === "approved" ? "success" : "neutral"}>
                    {r.status}
                  </Badge>
                  {r.status === "pending" && (
                    <>
                      <Button size="sm" disabled={busy} onClick={() => run(() => decideAccessRequest(appId, r.id, true))}>
                        Approve
                      </Button>
                      <Button size="sm" variant="ghost" disabled={busy} onClick={() => run(() => decideAccessRequest(appId, r.id, false))}>
                        Reject
                      </Button>
                    </>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </Panel>
    </Section>
  );
}
