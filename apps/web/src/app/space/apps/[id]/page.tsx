"use client";

import type React from "react";
import Link from "next/link";
import { useState, type ReactNode } from "react";
import { useParams } from "next/navigation";
import {
  getSpaceApp,
  issueSpaceSecret,
  revokeAppGrant,
  revokeSpaceSecret,
  setSpaceAppDestructive,
  setSpaceAppStatus,
} from "@/lib/space-api";
import { describeError, useAsync } from "@/lib/use-async";
import { dateTime, relativeTime } from "@/lib/format";
import { Badge, Button, ConfirmDialog, ErrorNote, Loading, Panel, Section } from "@/components/ui";
import { SecretReveal } from "../secret-reveal";
import { HostingPanel } from "./hosting-panel";
import type { SpaceVisibility } from "@/lib/space-hosting-api";

interface Pending {
  title: string;
  body: ReactNode;
  label: string;
  danger?: boolean;
  run: () => Promise<unknown>;
}

export default function SpaceAppDetailPage(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const { data: d, error, loading, reload } = useAsync(() => getSpaceApp(id), [id]);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [newSecret, setNewSecret] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<Pending | null>(null);

  async function act(fn: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setActionError(null);
    try {
      await fn();
      await reload();
    } catch (e) {
      setActionError(describeError(e));
    } finally {
      setBusy(false);
      setConfirm(null);
    }
  }

  if (loading && !d) return <Loading label="Loading app" />;
  if (!d) {
    return (
      <div className="space-y-4">
        <ErrorNote onRetry={() => void reload()}>{error ?? "App not found."}</ErrorNote>
        <Link href="/space/apps" className="text-sm text-accent hover:underline">
          Back to Space apps
        </Link>
      </div>
    );
  }
  const { app } = d;
  const active = app.status === "active";

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-semibold tracking-tight">{app.name}</h1>
            <Badge tone={active ? "success" : "warning"}>{active ? "Active" : "Suspended"}</Badge>
          </div>
          <p className="mt-1 text-sm text-muted">
            client_id <code className="font-mono text-xs text-ink">{app.id}</code> ·{" "}
            {app.type === "confidential" ? "Confidential" : "Public (PKCE)"} · created {dateTime(app.createdAt)}
          </p>
        </div>
        {d.canApprove && (
          <div className="flex gap-2">
            {active ? (
              <Button
                variant="danger"
                disabled={busy}
                onClick={() =>
                  setConfirm({
                    title: `Suspend ${app.name}?`,
                    body: "Every call it makes is refused until it is activated again.",
                    label: "Suspend app",
                    danger: true,
                    run: () => setSpaceAppStatus(app.id, "suspended"),
                  })
                }
              >
                Suspend
              </Button>
            ) : (
              <Button variant="primary" loading={busy} onClick={() => void act(() => setSpaceAppStatus(app.id, "active"))}>
                Activate
              </Button>
            )}
          </div>
        )}
      </header>

      <HostingPanel
        appId={id}
        initialVisibility={(app as { visibility?: SpaceVisibility }).visibility ?? "private"}
        initialDelegated={(app as { delegated?: boolean }).delegated ?? false}
      />

      {actionError && <ErrorNote>{actionError}</ErrorNote>}

      <div className="grid gap-4 md:grid-cols-2">
        <Panel className="p-4">
          <h2 className="mb-2 text-xs font-medium text-muted">Redirect URIs</h2>
          <ul className="space-y-1 font-mono text-xs">
            {app.redirectUris.length ? app.redirectUris.map((u) => <li key={u} className="break-all">{u}</li>) : <li className="text-muted">None</li>}
          </ul>
        </Panel>
        <Panel className="p-4">
          <h2 className="mb-2 text-xs font-medium text-muted">Scopes it may request</h2>
          <div className="flex flex-wrap gap-1">
            {app.allowedScopes.map((s) => (
              <Badge key={s} mono tone={s === "effect:destructive" ? "danger" : "neutral"}>
                {s}
              </Badge>
            ))}
          </div>
        </Panel>
      </div>

      {d.canApprove && (
        <Section title="Destructive actions">
          <Panel className="flex flex-wrap items-center justify-between gap-3 p-4">
            <p className="text-sm text-muted">
              Users may grant <code className="font-mono text-xs text-ink">effect:destructive</code>: delete data and take
              irreversible actions through this app.
            </p>
            <Button
              variant={app.requiresApproval ? "secondary" : "danger"}
              disabled={busy}
              onClick={() =>
                app.requiresApproval
                  ? setConfirm({
                      title: "Allow destructive actions?",
                      body: "Users will be able to let this app delete data and take irreversible actions on their behalf.",
                      label: "Allow",
                      danger: true,
                      run: () => setSpaceAppDestructive(app.id, true),
                    })
                  : void act(() => setSpaceAppDestructive(app.id, false))
              }
            >
              {app.requiresApproval ? "Allow" : "Disallow"}
            </Button>
          </Panel>
        </Section>
      )}

      {app.type === "confidential" && (
        <Section
          title="Client secrets"
          count={d.secrets.length}
          actions={
            <Button
              size="sm"
              disabled={busy || d.secrets.length >= 2}
              title={d.secrets.length >= 2 ? "Revoke one first: at most two secrets at a time" : undefined}
              onClick={() =>
                void act(async () => {
                  setNewSecret((await issueSpaceSecret(app.id)).clientSecret);
                })
              }
            >
              New secret
            </Button>
          }
        >
          {newSecret && (
            <div className="mb-3">
              <SecretReveal secret={newSecret} />
            </div>
          )}
          <Panel>
            {d.secrets.length === 0 ? (
              <p className="px-4 py-3 text-sm text-muted">No active secrets. The app cannot authenticate until you issue one.</p>
            ) : (
              <ul className="divide-y divide-rule">
                {d.secrets.map((s) => (
                  <li key={s.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 text-sm">
                    <span className="text-xs text-muted">
                      <span className="font-mono text-ink">id …{s.id.slice(-6)}</span> · created {dateTime(s.createdAt)} · last used{" "}
                      {relativeTime(s.lastUsedAt)}
                    </span>
                    <Button
                      size="sm"
                      variant="danger"
                      disabled={busy}
                      onClick={() =>
                        setConfirm({
                          title: "Revoke this secret?",
                          body: "Anything still using it stops authenticating immediately.",
                          label: "Revoke secret",
                          danger: true,
                          run: () => revokeSpaceSecret(app.id, s.id),
                        })
                      }
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
            )}
          </Panel>
          <p className="mt-2 text-xs text-subtle">Up to two at a time, so you can rotate without downtime.</p>
        </Section>
      )}

      <Section title="People who allowed this app" count={d.grants.length}>
        <Panel>
          {d.grants.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted">Nobody yet.</p>
          ) : (
            <ul className="divide-y divide-rule">
              {d.grants.map((g) => (
                <li key={g.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5">
                  <span className="min-w-0">
                    <span className="font-mono text-[0.8125rem] text-ink">{g.principalId}</span>
                    <span className="mt-1 flex flex-wrap gap-1">
                      {g.scopes.map((s) => (
                        <Badge key={s} mono>
                          {s}
                        </Badge>
                      ))}
                    </span>
                  </span>
                  <Button
                    size="sm"
                    variant="danger"
                    disabled={busy}
                    onClick={() =>
                      setConfirm({
                        title: `Revoke ${g.principalId}'s grant?`,
                        body: "They will need to allow the app again before it can act for them.",
                        label: "Revoke grant",
                        danger: true,
                        run: () => revokeAppGrant(app.id, g.id),
                      })
                    }
                  >
                    Revoke
                  </Button>
                </li>
              ))}
            </ul>
          )}
        </Panel>
      </Section>

      <ConfirmDialog
        open={confirm !== null}
        onClose={() => setConfirm(null)}
        title={confirm?.title ?? ""}
        body={confirm?.body}
        confirmLabel={confirm?.label ?? "Confirm"}
        danger={confirm?.danger}
        busy={busy}
        onConfirm={() => confirm && void act(confirm.run)}
      />
    </div>
  );
}
