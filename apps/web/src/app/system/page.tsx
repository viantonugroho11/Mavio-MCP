"use client";

import type React from "react";
import { useState } from "react";
import { apiUrl, getLiveness, getReadiness, getVaultStatus, listPlugins, setPluginEnabled, type PluginView } from "@/lib/api";
import { authMode } from "@/lib/auth-mode";
import { describeError, useAsync } from "@/lib/use-async";
import { dateTime } from "@/lib/format";
import { Badge, Button, ConfirmDialog, Empty, ErrorNote, Loading, Meta, PageHeader, Panel, Section } from "@/components/ui";

function Check({ ok, label }: { ok: boolean | undefined; label: string }): React.JSX.Element {
  return (
    <div className="flex items-center justify-between px-4 py-3">
      <span className="text-sm text-ink">{label}</span>
      {ok === undefined ? (
        <span className="text-xs text-muted">checking…</span>
      ) : (
        <span className="inline-flex items-center gap-2 text-sm">
          <span className={`lamp ${ok ? "lamp-on" : "lamp-off"}`} aria-hidden="true" />
          {ok ? "OK" : "Failing"}
        </span>
      )}
    </div>
  );
}

const PLUGIN_STATUS: Record<PluginView["status"], { label: string; tone: "success" | "neutral" | "danger" | "warning" }> = {
  running: { label: "Running", tone: "success" },
  disabled: { label: "Disabled", tone: "neutral" },
  failed: { label: "Failed", tone: "danger" },
  needs_approval: { label: "Needs approval", tone: "warning" },
  incompatible: { label: "Incompatible", tone: "danger" },
  not_installed: { label: "Not installed", tone: "warning" },
};

/** On, or on but not running because it failed. A changed plugin has to be enabled again. */
const isOn = (p: PluginView): boolean => p.enabled && p.status !== "needs_approval";

const contributions = (p: PluginView): string =>
  [
    p.contributes.importers?.length ? `importers ${p.contributes.importers.join(", ")}` : "",
    p.contributes.middleware?.length ? `middleware ${p.contributes.middleware.join(", ")}` : "",
  ]
    .filter(Boolean)
    .join("; ");

function enableNote(p: PluginView): string {
  const can = [
    p.permissions.includes("tool:intercept") && "see, change and block every tool call and its result",
    p.permissions.includes("network") && "connect to the network",
  ].filter(Boolean);
  const network =
    !p.networkEnforced && !p.permissions.includes("network")
      ? " It does not ask for network access, but this server's Node version cannot block it."
      : "";
  return `It runs in its own process, without the server's secrets. ${can.length ? `It will be able to ${can.join(", and ")}.` : "It asks for no permissions."}${network} Enable it only if you trust its author.`;
}

export default function SystemPage(): React.JSX.Element {
  const live = useAsync(() => getLiveness(), []);
  const ready = useAsync(() => getReadiness(), []);
  const vault = useAsync(() => getVaultStatus(), []);
  const plugins = useAsync(() => listPlugins(), []);
  const [toggle, setToggle] = useState<PluginView | null>(null);
  const [busy, setBusy] = useState(false);
  const [pluginError, setPluginError] = useState<string | null>(null);

  async function applyToggle(): Promise<void> {
    if (!toggle) return;
    setBusy(true);
    setPluginError(null);
    try {
      await setPluginEnabled(toggle.name, !isOn(toggle));
      setToggle(null);
      await plugins.reload();
    } catch (e) {
      setPluginError(describeError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-8">
      <PageHeader
        title="Health & plugins"
        description="Runtime status of this Mavio server and what it has loaded."
        actions={
          <Button
            onClick={() => {
              void live.reload();
              void ready.reload();
              void vault.reload();
              void plugins.reload();
            }}
          >
            Recheck
          </Button>
        }
      />

      <div className="grid gap-6 lg:grid-cols-2">
        <Section title="Health">
          <Panel className="divide-y divide-rule">
            <Check label="Process (/healthz)" ok={live.loading ? undefined : live.error ? false : live.data} />
            <Check label="Database" ok={ready.data ? ready.data.checks.database === "ok" : ready.error ? false : undefined} />
            <Check label="Cache (Redis)" ok={ready.data ? ready.data.checks.cache === "ok" : ready.error ? false : undefined} />
          </Panel>
          {ready.error && <p className="mt-2 text-xs text-danger">{ready.error}</p>}
        </Section>

        <Section title="Console">
          <Panel className="p-4">
            <Meta
              items={[
                ["API URL", <span key="a" className="break-all font-mono text-xs">{apiUrl()}</span>],
                ["Auth mode", authMode() === "single" ? "Single user" : "Multi user (sign-in)"],
              ]}
            />
          </Panel>
        </Section>
      </div>

      <Section title="Credential vault">
        {vault.loading ? (
          <Loading />
        ) : vault.error ? (
          <ErrorNote onRetry={() => void vault.reload()}>{vault.error}</ErrorNote>
        ) : vault.data ? (
          <Panel>
            <div className="border-b border-rule px-4 py-3 text-sm">
              Primary key <code className="font-mono text-xs text-ink">{vault.data.primaryKeyId}</code> ·{" "}
              <span className="tabular">{vault.data.totalRows}</span> encrypted upstream credentials
            </div>
            <ul className="divide-y divide-rule">
              {vault.data.keys.map((k) => (
                <li key={k.keyId} className="flex items-center justify-between px-4 py-2 text-sm">
                  <span className="flex items-center gap-2">
                    <code className="font-mono text-xs">{k.keyId}</code>
                    {k.keyId === vault.data!.primaryKeyId && <Badge tone="accent">primary</Badge>}
                  </span>
                  <span className="tabular text-xs text-muted">{k.rowCount} rows</span>
                </li>
              ))}
            </ul>
            <p className="border-t border-rule px-4 py-2 text-xs text-subtle">Key rotation and retirement re-encrypt stored credentials; follow docs/UPSTREAM_AUTH.md.</p>
          </Panel>
        ) : null}
      </Section>

      <Section title="Plugins" count={plugins.data?.length}>
        {pluginError && (
          <div className="mb-3">
            <ErrorNote>{pluginError}</ErrorNote>
          </div>
        )}
        {plugins.loading ? (
          <Loading />
        ) : plugins.error ? (
          <ErrorNote onRetry={() => void plugins.reload()}>{plugins.error}</ErrorNote>
        ) : (plugins.data ?? []).length === 0 ? (
          <Empty title="No plugins installed" />
        ) : (
          <Panel>
            <ul className="divide-y divide-rule">
              {(plugins.data ?? []).map((p) => (
                <li key={p.name} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                  <div className="min-w-0">
                    <p className="flex items-center gap-2">
                      <code className="font-mono text-[0.8125rem] text-ink">{p.name}</code>
                      <span className="font-mono text-xs text-muted">{p.version}</span>
                      <Badge tone={PLUGIN_STATUS[p.status].tone}>{PLUGIN_STATUS[p.status].label}</Badge>
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      API {p.mavioApi}
                      {contributions(p) && ` · ${contributions(p)}`}
                      {p.permissions.length > 0 && ` · permissions ${p.permissions.join(", ")}`}
                      {p.activatedAt && ` · active since ${dateTime(p.activatedAt)}`}
                    </p>
                    {p.error && <p className="mt-0.5 text-xs text-danger">{p.error}</p>}
                  </div>
                  <Button
                    size="sm"
                    variant={isOn(p) ? "danger" : "primary"}
                    disabled={!isOn(p) && (p.status === "incompatible" || p.status === "not_installed")}
                    onClick={() => setToggle(p)}
                  >
                    {isOn(p) ? "Disable" : "Enable"}
                  </Button>
                </li>
              ))}
            </ul>
          </Panel>
        )}
      </Section>

      <ConfirmDialog
        open={toggle !== null}
        onClose={() => setToggle(null)}
        title={`${toggle && isOn(toggle) ? "Disable" : "Enable"} ${toggle?.name ?? ""}?`}
        body={
          !toggle
            ? ""
            : isOn(toggle)
              ? "Its importers and middleware stop right away. Tool calls then run without the checks it made."
              : enableNote(toggle)
        }
        confirmLabel={toggle && isOn(toggle) ? "Disable" : "Enable"}
        danger={toggle !== null && isOn(toggle)}
        busy={busy}
        onConfirm={() => void applyToggle()}
      />
    </div>
  );
}
