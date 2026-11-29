"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import {
  getSpaceApp,
  issueSpaceSecret,
  revokeAppGrant,
  revokeSpaceSecret,
  setSpaceAppDestructive,
  setSpaceAppStatus,
  type SpaceApp,
  type SpaceGrant,
  type SpaceSecretInfo,
} from "@/lib/space-api";
import { SecretReveal } from "../secret-reveal";

interface Detail {
  app: SpaceApp;
  secrets: SpaceSecretInfo[];
  grants: SpaceGrant[];
  canApprove: boolean;
}

export default function SpaceAppDetailPage(): JSX.Element {
  const { id } = useParams<{ id: string }>();
  const [d, setD] = useState<Detail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [newSecret, setNewSecret] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    try {
      setD(await getSpaceApp(id));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  async function act(fn: () => Promise<unknown>): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!d) {
    return error ? <p className="text-sm text-rose-700 font-mono">{error}</p> : <p className="text-sm text-muted font-mono">Loading…</p>;
  }
  const { app } = d;
  const btn = "border border-rule px-3 py-1 rounded text-xs text-ink hover:border-ink/30 disabled:opacity-40";

  return (
    <section className="space-y-8">
      <div>
        <Link href="/space/apps" className="text-sm text-accent hover:underline">
          Space apps
        </Link>
        <h1 className="text-[2rem] leading-tight font-bold tracking-tight mt-2">{app.name}</h1>
        <p className="text-sm text-muted font-mono mt-1">
          client_id <span className="text-ink">{app.id}</span>, {app.type},{" "}
          <span className={app.status === "active" ? "text-emerald-700" : ""}>{app.status}</span>
        </p>
      </div>
      {error && <p className="text-sm text-rose-700 font-mono">{error}</p>}

      <div className="grid sm:grid-cols-2 gap-6 text-sm">
        <div>
          <h2 className="text-sm font-semibold text-ink mb-2">Redirect URIs</h2>
          <ul className="font-mono text-xs space-y-1">
            {app.redirectUris.length ? app.redirectUris.map((u) => <li key={u}>{u}</li>) : <li className="text-muted">none</li>}
          </ul>
        </div>
        <div>
          <h2 className="text-sm font-semibold text-ink mb-2">Allowed scopes</h2>
          <ul className="font-mono text-xs space-y-1">
            {app.allowedScopes.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ul>
        </div>
      </div>

      {d.canApprove && (
        <div className="border border-rule rounded p-4">
          <h2 className="text-sm font-semibold text-ink mb-3">Approval</h2>
          <div className="flex flex-wrap gap-3 items-center">
            {app.status === "active" ? (
              <button
                type="button"
                disabled={busy}
                className={btn}
                onClick={() => {
                  if (window.confirm(`Suspend ${app.name}? Every call it makes will be refused until reactivated.`)) {
                    void act(() => setSpaceAppStatus(app.id, "suspended"));
                  }
                }}
              >
                Suspend app
              </button>
            ) : (
              <button
                type="button"
                disabled={busy}
                className="bg-accent text-white px-3 py-1 rounded text-xs hover:bg-accent-hover disabled:opacity-40"
                onClick={() => void act(() => setSpaceAppStatus(app.id, "active"))}
              >
                Activate app
              </button>
            )}
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                disabled={busy}
                checked={!app.requiresApproval}
                onChange={(e) => {
                  const allowed = e.target.checked;
                  if (!allowed || window.confirm("Let users grant this app delete and other irreversible actions?")) {
                    void act(() => setSpaceAppDestructive(app.id, allowed));
                  }
                }}
              />
              Users may grant <code className="font-mono text-xs">effect:destructive</code>
            </label>
          </div>
        </div>
      )}

      {app.type === "confidential" && (
        <div className="border border-rule rounded p-4">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-semibold text-ink">Client secrets (max 2)</h2>
            <button
              type="button"
              disabled={busy || d.secrets.length >= 2}
              className={btn}
              onClick={() =>
                void act(async () => {
                  setNewSecret((await issueSpaceSecret(app.id)).clientSecret);
                })
              }
            >
              New secret
            </button>
          </div>
          {newSecret && (
            <div className="mb-3">
              <SecretReveal secret={newSecret} />
            </div>
          )}
          {d.secrets.length === 0 ? (
            <p className="text-sm text-muted font-mono">No active secrets.</p>
          ) : (
            <ul className="space-y-2 text-sm">
              {d.secrets.map((s) => (
                <li key={s.id} className="flex items-center justify-between">
                  <span className="font-mono text-xs text-muted">
                    created {new Date(s.createdAt).toLocaleString()} · last used{" "}
                    {s.lastUsedAt ? new Date(s.lastUsedAt).toLocaleString() : "never"}
                  </span>
                  <button
                    type="button"
                    disabled={busy}
                    className={btn}
                    onClick={() => {
                      if (window.confirm("Revoke this secret? Anything still using it will stop authenticating.")) {
                        void act(() => revokeSpaceSecret(app.id, s.id));
                      }
                    }}
                  >
                    Revoke
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <div className="border border-rule rounded p-4">
        <h2 className="text-sm font-semibold text-ink mb-3">People who allowed this app ({d.grants.length})</h2>
        {d.grants.length === 0 ? (
          <p className="text-sm text-muted font-mono">Nobody yet.</p>
        ) : (
          <ul className="space-y-2 text-sm">
            {d.grants.map((g) => (
              <li key={g.id} className="flex items-center justify-between gap-4">
                <span>
                  <span className="font-mono text-ink">{g.principalId}</span>{" "}
                  <span className="font-mono text-xs text-muted">{g.scopes.join(" ")}</span>
                </span>
                <button
                  type="button"
                  disabled={busy}
                  className={btn}
                  onClick={() => {
                    if (window.confirm(`Revoke ${g.principalId}'s access? They'll need to allow the app again.`)) {
                      void act(() => revokeAppGrant(app.id, g.id));
                    }
                  }}
                >
                  Revoke
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
