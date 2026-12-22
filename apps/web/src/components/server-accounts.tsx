"use client";

import type React from "react";
import { useState } from "react";
import {
  createAccount,
  deleteAccount,
  getMyCredential,
  listAccounts,
  testAccount,
  updateAccount,
  type AccountProbe,
  type ServerAccount,
} from "@/lib/api";
import { describeError, useAsync } from "@/lib/use-async";
import { ConnectDialog } from "@/components/connect-dialog";
import { Badge, Button, ConfirmDialog, ErrorNote, Loading, Panel } from "@/components/ui";

const inputCls = "field-mono";

/**
 * Child accounts of one server: one tool, several instances (for example
 * Grafana prod and staging). `credentialLabel` is set when the server takes
 * per-user credentials, which turns on Connect for each account.
 */
export function ServerAccounts({
  serverId,
  credentialLabel,
}: {
  serverId: string;
  credentialLabel?: string;
}): React.JSX.Element {
  const accounts = useAsync(() => listAccounts(serverId), [serverId]);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [toDelete, setToDelete] = useState<ServerAccount | null>(null);

  async function act(account: ServerAccount, fn: () => Promise<unknown>): Promise<boolean> {
    setBusyId(account.id);
    setActionError(null);
    try {
      await fn();
      await accounts.reload();
      return true;
    } catch (e) {
      setActionError(describeError(e));
      return false;
    } finally {
      setBusyId(null);
    }
  }

  async function remove(): Promise<void> {
    if (!toDelete) return;
    const target = toDelete;
    await act(target, async () => {
      await deleteAccount(serverId, target.id);
      setToDelete(null);
    });
  }

  return (
    <Panel className="space-y-4 p-5">
      <div className="flex items-center justify-between gap-4">
        <div>
          <h3 className="text-sm font-medium">Accounts</h3>
          <p className="text-xs text-muted">
            Connect this tool to more than one instance. Agents pick one with <span className="font-mono">{serverId}@account-id.tool</span>.
          </p>
        </div>
      </div>

      {accounts.error ? (
        <ErrorNote onRetry={() => void accounts.reload()}>{accounts.error}</ErrorNote>
      ) : !accounts.data ? (
        <Loading label="Loading accounts" />
      ) : (
        <ul className="divide-y divide-rule">
          {accounts.data.map((a) => (
            <AccountRow
              key={a.id}
              serverId={serverId}
              account={a}
              credentialLabel={credentialLabel}
              busy={busyId === a.id}
              onSetDefault={() => void act(a, () => updateAccount(serverId, a.id, { isDefault: true }))}
              onToggle={() => void act(a, () => updateAccount(serverId, a.id, { enabled: !a.enabled }))}
              onSaveOverrides={(overrides) => act(a, () => updateAccount(serverId, a.id, { transportOverrides: overrides }))}
              onDelete={() => setToDelete(a)}
              onChanged={() => void accounts.reload()}
            />
          ))}
        </ul>
      )}

      {actionError && <ErrorNote>{actionError}</ErrorNote>}

      <AddAccountForm serverId={serverId} onAdded={() => void accounts.reload()} />

      <ConfirmDialog
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        title={`Delete account ${toDelete?.label ?? ""}?`}
        danger
        busy={!!toDelete && busyId === toDelete.id}
        confirmLabel="Delete account"
        onConfirm={() => void remove()}
        body={<>Your stored credential for this account is removed too. Other accounts are not affected.</>}
      />
    </Panel>
  );
}

function AccountRow({
  serverId,
  account,
  credentialLabel,
  busy,
  onSetDefault,
  onToggle,
  onSaveOverrides,
  onDelete,
  onChanged,
}: {
  serverId: string;
  account: ServerAccount;
  credentialLabel?: string;
  busy: boolean;
  onSetDefault: () => void;
  onToggle: () => void;
  onSaveOverrides: (overrides: Record<string, unknown>) => Promise<boolean>;
  onDelete: () => void;
  onChanged: () => void;
}): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [draftError, setDraftError] = useState<string | null>(null);
  const [probe, setProbe] = useState<AccountProbe | null>(null);
  const [probing, setProbing] = useState(false);
  // Only servers with per-user credentials have a connection state to show.
  const cred = useAsync(
    () => (credentialLabel ? getMyCredential(serverId, account.id) : Promise.resolve(null)),
    [serverId, account.id, credentialLabel],
  );
  const connected = cred.data?.configured ?? false;
  const url = typeof account.transportOverrides.url === "string" ? account.transportOverrides.url : null;

  return (
    <li className="flex flex-wrap items-center justify-between gap-3 py-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{account.label}</span>
          {account.isDefault && <Badge>Default</Badge>}
          {!account.enabled && <Badge tone="warning">Disabled</Badge>}
          {credentialLabel && cred.data && (
            <Badge tone={connected ? "success" : "neutral"}>{connected ? "Connected" : "Not connected"}</Badge>
          )}
        </div>
        <p className="break-all font-mono text-xs text-muted">
          {url ?? "Uses the server's own endpoint"} · <span>{account.id}</span>
        </p>
        {probe && (
          <p className={`text-xs ${probe.ok ? "text-success" : "text-danger"}`}>
            {probe.ok
              ? `Reachable · ${probe.toolCount ?? 0} tools · ${probe.latencyMs ?? 0} ms`
              : `Not reachable${probe.code ? ` (${probe.code})` : ""}: ${probe.error ?? "unknown error"}`}
          </p>
        )}
        {editing && (
          <div className="space-y-2 pt-2">
            <textarea
              aria-label="Transport overrides JSON"
              className={`${inputCls} min-h-32 w-full`}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={busy}
            />
            <p className="text-xs text-muted">
              Masked values (***) keep the stored secret. Type a new value to replace it.
            </p>
            {draftError && <p className="text-xs text-danger">{draftError}</p>}
            <div className="flex gap-2">
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => {
                  let parsed: unknown;
                  try {
                    parsed = JSON.parse(draft || "{}");
                  } catch {
                    setDraftError("Not valid JSON");
                    return;
                  }
                  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
                    setDraftError("Must be a JSON object");
                    return;
                  }
                  setDraftError(null);
                  void onSaveOverrides(parsed as Record<string, unknown>).then((ok) => {
                    if (ok) setEditing(false);
                  });
                }}
              >
                Save overrides
              </Button>
              <Button disabled={busy} onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {credentialLabel && (
          <Button variant={connected ? "secondary" : "primary"} disabled={busy || !cred.data} onClick={() => setOpen(true)}>
            {connected ? "Manage" : "Connect"}
          </Button>
        )}
        <Button
          disabled={busy || probing}
          onClick={async () => {
            setProbing(true);
            try {
              setProbe(await testAccount(serverId, account.id));
            } catch (e) {
              setProbe({ ok: false, accountId: account.id, error: describeError(e) });
            } finally {
              setProbing(false);
            }
          }}
        >
          {probing ? "Testing…" : "Test"}
        </Button>
        <Button
          disabled={busy || editing}
          onClick={() => {
            setDraft(JSON.stringify(account.transportOverrides, null, 2));
            setDraftError(null);
            setEditing(true);
          }}
        >
          Edit
        </Button>
        {!account.isDefault && (
          <Button disabled={busy} onClick={onSetDefault}>
            Set default
          </Button>
        )}
        {!account.isDefault && (
          <Button disabled={busy} onClick={onToggle}>
            {account.enabled ? "Disable" : "Enable"}
          </Button>
        )}
        {!account.isDefault && (
          <Button variant="danger" disabled={busy} onClick={onDelete}>
            Delete
          </Button>
        )}
      </div>
      {credentialLabel && (
        <ConnectDialog
          serverId={serverId}
          accountId={account.id}
          accountLabel={account.label}
          open={open}
          onClose={() => setOpen(false)}
          onChanged={() => {
            void cred.reload();
            onChanged();
          }}
        />
      )}
    </li>
  );
}

function AddAccountForm({ serverId, onAdded }: { serverId: string; onAdded: () => void }): React.JSX.Element {
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent): Promise<void> {
    e.preventDefault();
    if (!label.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await createAccount(serverId, { label: label.trim(), url: url.trim() || undefined });
      setLabel("");
      setUrl("");
      onAdded();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={(e) => void submit(e)} className="grid gap-2 border-t border-rule pt-4 sm:grid-cols-[1fr_2fr_auto]">
      <input
        className={inputCls}
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="label, e.g. staging"
        aria-label="Account label"
        disabled={busy}
      />
      <input
        className={inputCls}
        value={url}
        onChange={(e) => setUrl(e.target.value)}
        placeholder="endpoint URL (optional, http servers)"
        aria-label="Account endpoint URL"
        disabled={busy}
      />
      <Button type="submit" variant="primary" disabled={busy || !label.trim()}>
        Add account
      </Button>
      {error && <p className="text-xs text-danger sm:col-span-3">{error}</p>}
    </form>
  );
}
