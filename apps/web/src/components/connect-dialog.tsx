"use client";

import type React from "react";
import { useEffect, useState } from "react";
import {
  clearMyCredential,
  getMyCredential,
  setMyCredential,
  type UserCredentialStatus,
} from "@/lib/api";
import { describeError } from "@/lib/use-async";
import { Button, Dialog, ErrorNote, Loading } from "@/components/ui";

const inputCls = "field-mono";

/**
 * Modal where a user connects a server with their own credentials.
 * Secret values are write-only: they are never shown again after saving.
 */
export function ConnectDialog({
  serverId,
  accountId,
  accountLabel,
  open,
  onClose,
  onChanged,
}: {
  serverId: string;
  /** Account to connect; omitted means the default account. */
  accountId?: string;
  accountLabel?: string;
  open: boolean;
  onClose: () => void;
  onChanged?: (connected: boolean) => void;
}): React.JSX.Element {
  const [status, setStatus] = useState<UserCredentialStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [value, setValue] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setStatus(null);
    setLoadError(null);
    setError(null);
    setValue("");
    setValues({});
    getMyCredential(serverId, accountId)
      .then(setStatus)
      .catch((e: unknown) => setLoadError(describeError(e)));
  }, [open, serverId, accountId]);

  const fields = status?.fields;
  const label = status?.label ?? "API key";
  const connected = status?.configured ?? false;
  const ready = fields?.length
    ? fields.every((f) => (values[f.name] ?? f.value ?? "").trim())
    : Boolean(value.trim());

  async function submit(): Promise<void> {
    if (!ready) return;
    setBusy(true);
    setError(null);
    try {
      if (fields?.length) {
        const out: Record<string, string> = {};
        for (const f of fields) out[f.name] = (values[f.name] ?? f.value ?? "").trim();
        await setMyCredential(serverId, out, accountId);
      } else {
        await setMyCredential(serverId, value.trim(), accountId);
      }
      onChanged?.(true);
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  async function disconnect(): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await clearMyCredential(serverId, accountId);
      onChanged?.(false);
      onClose();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={
        connected
          ? `Manage ${accountLabel ?? serverId} connection`
          : `Connect to ${accountLabel ?? serverId}`
      }
      footer={
        <>
          {connected && (
            <Button variant="danger" disabled={busy} onClick={() => void disconnect()}>
              Disconnect
            </Button>
          )}
          <Button onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" disabled={busy || !ready || !status} onClick={() => void submit()}>
            {connected ? "Update" : "Connect"}
          </Button>
        </>
      }
    >
      {loadError ? (
        <ErrorNote>{loadError}</ErrorNote>
      ) : !status ? (
        <Loading label="Loading" />
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <p className="text-sm text-muted">
            Enter your own {label === "API key" ? "details" : label}. They are stored encrypted and used only for your
            requests.
          </p>
          {fields?.length ? (
            fields.map((f) => (
              <label key={f.name} className="block space-y-1">
                <span className="text-xs text-muted">
                  {f.label}
                  {f.label !== f.name && <span className="ml-1 font-mono">({f.name})</span>}
                </span>
                <input
                  type={f.secret ? "password" : "text"}
                  autoComplete="off"
                  value={values[f.name] ?? f.value ?? ""}
                  onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                  placeholder={f.secret && connected ? "Enter again to update" : ""}
                  className={inputCls}
                />
              </label>
            ))
          ) : (
            <input
              type="password"
              autoComplete="off"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              aria-label={label}
              placeholder={`Paste your ${label}`}
              className={inputCls}
            />
          )}
          {connected && fields?.some((f) => f.secret) && (
            <p className="text-xs text-muted">Secret values are never shown again. Re-enter them to update.</p>
          )}
          {error && <p className="text-xs text-danger">{error}</p>}
          <button type="submit" className="hidden" aria-hidden="true" tabIndex={-1} />
        </form>
      )}
    </Dialog>
  );
}
