"use client";

import type React from "react";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { createSpaceApp, listSpaceApps, type SpaceApp, type SpaceAppType } from "@/lib/space-api";
import { describeError, useAsync } from "@/lib/use-async";
import { dateTime } from "@/lib/format";
import { Badge, Button, Dialog, Empty, ErrorNote, Field, Loading, PageHeader, Table, Td, Th } from "@/components/ui";
import { SecretReveal } from "./secret-reveal";

const split = (s: string): string[] =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

const SCOPE_HELP = "tools:read, server:<id>, tool:<server>.<tool>, effect:read, effect:write, effect:destructive";

export default function SpaceAppsPage(): React.JSX.Element {
  const { data, error, loading, reload } = useAsync(() => listSpaceApps(), []);
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<{ app: SpaceApp; clientSecret?: string } | null>(null);

  const apps = data?.apps ?? [];

  return (
    <div>
      <PageHeader
        title="Space apps"
        description={
          <>
            OAuth clients that call Mavio tools on behalf of the people who allow them.{" "}
            {data && (data.canApprove ? "You can activate apps in this workspace." : "A workspace admin activates new apps.")}
          </>
        }
        actions={
          <>
            <Link href="/space" className="text-sm text-muted hover:text-ink">
              My grants
            </Link>
            <Button variant="primary" onClick={() => setCreating(true)}>
              New app
            </Button>
          </>
        }
      />

      {created && (
        <div className="mb-5 rounded-lg border border-rule bg-panel p-4">
          <p className="mb-3 text-sm">
            Created <span className="font-medium">{created.app.name}</span>. Client id{" "}
            <code className="font-mono text-xs">{created.app.id}</code>
            {created.app.status === "suspended" && <span className="text-muted">. It stays suspended until an admin activates it.</span>}
          </p>
          {created.clientSecret && <SecretReveal secret={created.clientSecret} />}
          <div className="mt-3 flex gap-2">
            <Link href={`/space/apps/${encodeURIComponent(created.app.id)}`} className="text-xs text-accent hover:underline">
              Open app
            </Link>
            <button type="button" className="text-xs text-muted hover:text-ink" onClick={() => setCreated(null)}>
              Dismiss
            </button>
          </div>
        </div>
      )}

      {error && <ErrorNote onRetry={() => void reload()}>{error}</ErrorNote>}
      {loading && !data && <Loading label="Loading apps" />}
      {data && apps.length === 0 && (
        <Empty title="No apps registered" action={<Button variant="primary" onClick={() => setCreating(true)}>New app</Button>}>
          Register an app to let it act for users through Mavio Space.
        </Empty>
      )}

      {apps.length > 0 && (
        <Table>
          <thead>
            <tr>
              <Th>App</Th>
              <Th>Type</Th>
              <Th>Status</Th>
              <Th className="hidden md:table-cell">Destructive scope</Th>
              <Th className="hidden lg:table-cell">Created</Th>
            </tr>
          </thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.id} className="hover:bg-panel-hover">
                <Td>
                  <Link href={`/space/apps/${encodeURIComponent(a.id)}`} className="font-medium text-ink hover:text-accent">
                    {a.name}
                  </Link>
                  <span className="block font-mono text-2xs text-subtle">{a.id}</span>
                </Td>
                <Td className="text-muted">{a.type === "confidential" ? "Confidential" : "Public (PKCE)"}</Td>
                <Td>
                  <Badge tone={a.status === "active" ? "success" : "warning"}>{a.status === "active" ? "Active" : "Suspended"}</Badge>
                </Td>
                <Td className="hidden text-muted md:table-cell">{a.requiresApproval ? "Not allowed" : "Allowed"}</Td>
                <Td className="hidden text-xs text-muted lg:table-cell">{dateTime(a.createdAt)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      )}

      <CreateAppDialog
        open={creating}
        onClose={() => setCreating(false)}
        onCreated={(r) => {
          setCreated(r);
          setCreating(false);
          void reload();
        }}
      />
    </div>
  );
}

function CreateAppDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean;
  onClose: () => void;
  onCreated: (r: { app: SpaceApp; clientSecret?: string }) => void;
}): React.JSX.Element {
  const [form, setForm] = useState({ name: "", type: "confidential" as SpaceAppType, redirectUris: "", scopes: "tools:read effect:read" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const uris = split(form.redirectUris);
  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await createSpaceApp({ name: form.name.trim(), type: form.type, redirectUris: uris, allowedScopes: split(form.scopes) });
      setForm({ ...form, name: "", redirectUris: "" });
      onCreated(r);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onClose={onClose} title="New Space app">
      <form onSubmit={(e) => void submit(e)} className="space-y-4">
        <Field label="Name">
          <input required autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className="field" />
        </Field>
        <Field label="Type">
          <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as SpaceAppType })} className="field">
            <option value="confidential">Confidential: runs on a server, has a client secret</option>
            <option value="public">Public: browser or mobile, no secret, PKCE only</option>
          </select>
        </Field>
        <Field
          label="Redirect URIs"
          hint="One per line, matched exactly. The server checks which schemes it accepts."
        >
          <textarea
            rows={2}
            value={form.redirectUris}
            onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
            placeholder="https://app.example.com/oauth/callback"
            className="field-mono resize-y"
          />
        </Field>
        <Field label="Scopes the app may request" hint={`Space separated. Available: ${SCOPE_HELP}`}>
          <input value={form.scopes} onChange={(e) => setForm({ ...form, scopes: e.target.value })} className="field-mono" />
        </Field>
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex justify-end gap-2 border-t border-rule pt-4">
          <Button onClick={onClose}>Cancel</Button>
          <Button type="submit" variant="primary" loading={busy}>
            Create app
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
