"use client";

import type React from "react";
import Link from "next/link";
import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { clearMyCredential, deleteServer, describeServer, getMyCredential, listTraces, setMyCredential, setUserCredentialSpec, type UserCredentialSpec, type PromptInfo, type ResourceInfo } from "@/lib/api";
import { describeError, useAsync } from "@/lib/use-async";
import { FAIL_STAGE_LABEL, dateTime, relativeTime, sourceLabel } from "@/lib/format";
import { ToolExplorer } from "@/components/tool-explorer";
import {
  Badge,
  Button,
  ButtonLink,
  ConfirmDialog,
  Empty,
  ErrorNote,
  Loading,
  Meta,
  Panel,
  Section,
  StatusDot,
  Tabs,
} from "@/components/ui";

type Tab = "tools" | "resources" | "prompts" | "connection" | "activity";

export default function ServerDetailPage(): React.JSX.Element {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const desc = useAsync(() => describeServer(id), [id]);
  const [tab, setTab] = useState<Tab>("tools");
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  if (desc.loading && !desc.data) return <Loading label="Loading server" />;
  if (desc.error || !desc.data) {
    return (
      <div className="space-y-4">
        <h1 className="font-mono text-lg">{id}</h1>
        <ErrorNote onRetry={() => void desc.reload()}>
          Could not describe this server. {desc.error}
        </ErrorNote>
        <Link href="/servers" className="text-sm text-accent hover:underline">
          Back to servers
        </Link>
      </div>
    );
  }

  const { server, tools, resources, prompts, serverInfo, transportMeta, snapshotVersion, snapshotTakenAt } = desc.data;
  const enc = encodeURIComponent(server.id);

  async function remove(): Promise<void> {
    setDeleting(true);
    setDeleteError(null);
    try {
      await deleteServer(server.id);
      router.push("/servers");
    } catch (e) {
      setDeleteError(describeError(e));
      setDeleting(false);
    }
  }

  return (
    <div>
      <header className="flex flex-wrap items-start justify-between gap-4 pb-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-3">
            <h1 className="font-mono text-xl font-semibold tracking-tight">{server.id}</h1>
            <StatusDot status={server.status} />
            {server.approvalStatus && server.approvalStatus !== "approved" && (
              <Badge tone={server.approvalStatus === "rejected" ? "danger" : "warning"}>
                {server.approvalStatus === "rejected" ? "Rejected" : "Awaiting approval"}
              </Badge>
            )}
          </div>
          <p className="mt-1 text-sm text-muted">
            {server.name && server.name !== server.id && <span className="text-ink">{server.name} · </span>}
            {sourceLabel(server.sourceType)} · {server.workspaceId}/{server.projectId}
            {server.lastCheckedAt && <> · checked {relativeTime(server.lastCheckedAt)}</>}
          </p>
          {server.tags && server.tags.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1">
              {server.tags.map((t) => (
                <Badge key={t} mono>
                  {t}
                </Badge>
              ))}
            </div>
          )}
        </div>
        <div className="flex flex-wrap gap-2">
          <ButtonLink href={`/playground?server=${enc}`} variant="primary">
            Open in playground
          </ButtonLink>
          <ButtonLink href={`/servers/${enc}/traces`}>Traces</ButtonLink>
          <ButtonLink href={`/servers/${enc}/history`}>Capability history</ButtonLink>
          <Button variant="danger" onClick={() => setConfirm(true)}>
            Delete
          </Button>
        </div>
      </header>

      {server.rejectionReason && (
        <div className="mb-4">
          <ErrorNote>Rejected: {server.rejectionReason}</ErrorNote>
        </div>
      )}
      {deleteError && (
        <div className="mb-4">
          <ErrorNote>{deleteError}</ErrorNote>
        </div>
      )}

      <Tabs
        label="Server sections"
        value={tab}
        onChange={setTab}
        tabs={[
          { value: "tools", label: "Tools", count: tools.length },
          { value: "resources", label: "Resources", count: resources.length },
          { value: "prompts", label: "Prompts", count: prompts.length },
          { value: "connection", label: "Connection" },
          { value: "activity", label: "Activity" },
        ]}
      />

      <div role="tabpanel" id={`panel-${tab}`} aria-labelledby={`tab-${tab}`} className="pt-5">
        {tab === "tools" && <ToolExplorer serverId={server.id} tools={tools} />}
        {tab === "resources" && <ResourceList resources={resources} />}
        {tab === "prompts" && <PromptList prompts={prompts} />}
        {tab === "connection" && (
          <div className="space-y-6">
            <Panel className="p-5">
              <Meta
                items={[
                  ["Transport", <span key="k" className="font-mono">{transportMeta.kind}</span>],
                  !!transportMeta.endpoint && ["Endpoint", <span key="e" className="break-all font-mono text-xs">{transportMeta.endpoint}</span>],
                  !!transportMeta.command && ["Command", <span key="c" className="break-all font-mono text-xs">{transportMeta.command}</span>],
                  ["TLS", transportMeta.tls ? <span className="text-success">Enabled</span> : <span className="text-warning">Not used</span>],
                  !!serverInfo?.name && ["Reported name", serverInfo.name],
                  !!serverInfo?.version && ["Reported version", <span key="v" className="font-mono">{serverInfo.version}</span>],
                  ["Snapshot", snapshotVersion ? <span key="s" className="font-mono text-xs">{snapshotVersion}</span> : "None yet"],
                  !!snapshotTakenAt && ["Snapshot taken", dateTime(snapshotTakenAt)],
                  !!server.submittedBy && ["Submitted by", <span key="sb" className="font-mono text-xs">{server.submittedBy}</span>],
                  !!server.approvedBy && ["Approved by", <span key="ab" className="font-mono text-xs">{server.approvedBy} · {dateTime(server.approvedAt)}</span>],
                ]}
              />
            </Panel>
            {!!server.metadata?.userCredential && <MyCredential serverId={server.id} />}
            <CredentialSpecAdmin
              serverId={server.id}
              current={server.metadata?.userCredential}
              onSaved={() => void desc.reload()}
            />
            <p className="text-xs text-muted">
              Connection settings are fixed at import. To change them, delete the server and import it again.
            </p>
          </div>
        )}
        {tab === "activity" && <Activity serverId={server.id} />}
      </div>

      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        title={`Delete ${server.id}?`}
        danger
        busy={deleting}
        confirmLabel="Delete server"
        onConfirm={() => void remove()}
        body={
          <>
            Agents lose access to its {tools.length} {tools.length === 1 ? "tool" : "tools"} immediately. This cannot be
            undone; you would need to import the source again.
          </>
        }
      />
    </div>
  );
}

function Activity({ serverId }: { serverId: string }): React.JSX.Element {
  const traces = useAsync(() => listTraces({ server: serverId, limit: 20 }), [serverId]);
  if (traces.loading) return <Loading label="Loading activity" />;
  if (traces.error) return <ErrorNote onRetry={() => void traces.reload()}>{traces.error}</ErrorNote>;
  const list = traces.data ?? [];
  if (list.length === 0) {
    return (
      <Empty title="No traced calls for this server">
        Set <code className="font-mono text-xs">metadata.trace.enabled = true</code> on the server to record calls.
      </Empty>
    );
  }
  return (
    <Section
      title="Last traced calls"
      count={list.length}
      actions={
        <Link href={`/servers/${encodeURIComponent(serverId)}/traces`} className="text-xs text-muted hover:text-ink">
          All traces
        </Link>
      }
    >
      <Panel>
        <ul className="divide-y divide-rule">
          {list.map((t) => (
            <li key={t.id}>
              <Link
                href={`/servers/${encodeURIComponent(serverId)}/traces/${encodeURIComponent(t.id)}`}
                className="flex items-center justify-between gap-3 px-4 py-2.5 text-sm hover:bg-panel-hover"
              >
                <span className="truncate font-mono text-[0.8125rem]">{t.toolName}</span>
                <span className="flex shrink-0 items-center gap-3 text-xs text-muted">
                  {t.failStage ? <Badge tone="danger">{FAIL_STAGE_LABEL[t.failStage] ?? t.failStage}</Badge> : <Badge tone="success">OK</Badge>}
                  <span className="tabular">{t.latencyMs} ms</span>
                  <span>{relativeTime(t.timestamp)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      </Panel>
    </Section>
  );
}

function ResourceList({ resources }: { resources: ResourceInfo[] }): React.JSX.Element {
  if (resources.length === 0) return <Empty title="No resources">This server does not expose MCP resources.</Empty>;
  return (
    <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-panel">
      {resources.map((r) => (
        <li key={r.uri} className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <code className="break-all font-mono text-[0.8125rem] text-ink">{r.uri}</code>
            {r.mimeType && <Badge mono>{r.mimeType}</Badge>}
          </div>
          {r.name && <p className="mt-0.5 text-sm text-ink">{r.name}</p>}
          {r.description && <p className="mt-0.5 text-sm text-muted">{r.description}</p>}
        </li>
      ))}
    </ul>
  );
}

function PromptList({ prompts }: { prompts: PromptInfo[] }): React.JSX.Element {
  if (prompts.length === 0) return <Empty title="No prompts">This server does not expose MCP prompts.</Empty>;
  return (
    <ul className="divide-y divide-rule overflow-hidden rounded-lg border border-rule bg-panel">
      {prompts.map((p) => (
        <li key={p.name} className="px-4 py-3">
          <code className="font-mono text-[0.8125rem] text-ink">{p.name}</code>
          {p.description && <p className="mt-0.5 text-sm text-muted">{p.description}</p>}
          {p.arguments && p.arguments.length > 0 && (
            <ul className="mt-2 space-y-1">
              {p.arguments.map((a) => (
                <li key={a.name} className="flex flex-wrap items-baseline gap-2 text-xs">
                  <span className="font-mono text-ink">{a.name}</span>
                  {a.required && <span className="text-2xs text-bronze">required</span>}
                  {a.description && <span className="text-muted">{a.description}</span>}
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

function MyCredential({ serverId }: { serverId: string }): React.JSX.Element {
  const status = useAsync(() => getMyCredential(serverId), [serverId]);
  const [value, setValue] = useState("");
  const [values, setValues] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fields = status.data?.fields;
  const label = status.data?.label ?? "API key";
  const configured = status.data?.configured ?? false;
  const ready = fields?.length
    ? fields.every((f) => (values[f.name] ?? f.value ?? "").trim())
    : Boolean(value.trim());

  async function run(fn: () => Promise<void>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setValue("");
      setValues({});
      await status.reload();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  function save(): void {
    if (!ready) return;
    if (fields?.length) {
      const out: Record<string, string> = {};
      for (const f of fields) out[f.name] = (values[f.name] ?? f.value ?? "").trim();
      void run(() => setMyCredential(serverId, out));
    } else {
      void run(() => setMyCredential(serverId, value.trim()));
    }
  }

  const inputCls = "min-w-0 flex-1 rounded-md border border-border bg-transparent px-3 py-2 font-mono text-sm";
  return (
    <Panel className="space-y-3 p-5">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-medium">Your credentials</h3>
        {status.data && <Badge>{configured ? "Configured" : "Not set"}</Badge>}
      </div>
      <p className="text-xs text-muted">
        This server uses your own {label}. Stored encrypted, used only for your calls. Secret values are never shown again.
      </p>
      {status.error && <ErrorNote onRetry={() => void status.reload()}>{status.error}</ErrorNote>}
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {fields?.length ? (
          fields.map((f) => (
            <label key={f.name} className="block space-y-1">
              <span className="text-xs text-muted">
                {f.label} <span className="font-mono">({f.name})</span>
              </span>
              <input
                type={f.secret ? "password" : "text"}
                autoComplete="off"
                value={values[f.name] ?? f.value ?? ""}
                onChange={(e) => setValues({ ...values, [f.name]: e.target.value })}
                placeholder={f.secret && configured ? "Paste a new value to replace" : ""}
                className={`${inputCls} w-full`}
              />
            </label>
          ))
        ) : (
          <input
            type="password"
            autoComplete="off"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder={configured ? "Paste a new key to replace" : `Paste your ${label}`}
            aria-label={label}
            className={`${inputCls} w-full`}
          />
        )}
        <div className="flex gap-2">
          <Button type="submit" disabled={busy || !ready}>
            {configured ? "Replace" : "Save"}
          </Button>
          {configured && (
            <Button type="button" disabled={busy} onClick={() => void run(() => clearMyCredential(serverId))}>
              Remove
            </Button>
          )}
        </div>
      </form>
      {error && <p className="text-xs text-danger">{error}</p>}
    </Panel>
  );
}

/** Admin: make each user supply their own env vars / headers for this server. */
function CredentialSpecAdmin({
  serverId,
  current,
  onSaved,
}: {
  serverId: string;
  current: UserCredentialSpec | undefined;
  onSaved: () => void;
}): React.JSX.Element {
  const [names, setNames] = useState((current?.fields ?? []).map((f) => f.name).join(", "));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(spec: UserCredentialSpec | null): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await setUserCredentialSpec(serverId, spec);
      onSaved();
    } catch (e) {
      setError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  const fields = names
    .split(",")
    .map((n) => n.trim())
    .filter(Boolean)
    .map((name) => ({ name, secret: !/(url|host|endpoint)$/i.test(name) }));

  return (
    <Panel className="space-y-3 p-5">
      <h3 className="text-sm font-medium">Per-user credentials (admin)</h3>
      <p className="text-xs text-muted">
        List the env vars (stdio) or headers (http) each user must fill in themselves, comma-separated. Leave empty and
        save to turn it off.
      </p>
      <input
        value={names}
        onChange={(e) => setNames(e.target.value)}
        placeholder="GRAFANA_URL, GRAFANA_SERVICE_ACCOUNT_TOKEN"
        className="w-full rounded-md border border-border bg-transparent px-3 py-2 font-mono text-sm"
      />
      <div className="flex gap-2">
        <Button
          disabled={busy}
          onClick={() => void save(fields.length ? { ...current, label: current?.label, fields } : null)}
        >
          {current ? "Update" : "Require per-user credentials"}
        </Button>
      </div>
      {error && <p className="text-xs text-danger">{error}</p>}
    </Panel>
  );
}
