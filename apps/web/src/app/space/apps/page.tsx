"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { createSpaceApp, listSpaceApps, type SpaceApp, type SpaceAppType } from "@/lib/space-api";
import { SecretReveal } from "./secret-reveal";

const lines = (s: string) =>
  s
    .split(/[\s,]+/)
    .map((x) => x.trim())
    .filter(Boolean);

export default function SpaceAppsPage(): JSX.Element {
  const [apps, setApps] = useState<SpaceApp[] | null>(null);
  const [canApprove, setCanApprove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<{ app: SpaceApp; clientSecret?: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ name: "", type: "confidential" as SpaceAppType, redirectUris: "", scopes: "tools:read effect:read" });

  const refresh = async (): Promise<void> => {
    try {
      const r = await listSpaceApps();
      setApps(r.apps);
      setCanApprove(r.canApprove);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  async function submit(e: FormEvent): Promise<void> {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await createSpaceApp({
        name: form.name,
        type: form.type,
        redirectUris: lines(form.redirectUris),
        allowedScopes: lines(form.scopes),
      });
      setCreated(r);
      setForm({ ...form, name: "", redirectUris: "" });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }

  const input = "mt-1.5 w-full border border-rule rounded px-3 py-2 text-[0.9375rem] bg-panel text-ink";
  const codeInput = `${input} font-mono text-sm`;

  return (
    <section>
      <div className="flex items-baseline justify-between mb-6">
        <h1 className="text-[2rem] leading-tight font-bold tracking-tight">Space apps</h1>
        <Link href="/space" className="text-sm text-accent hover:underline">
          My apps
        </Link>
      </div>
      <p className="text-sm text-muted mb-6">
        Register an app so it can call Mavio tools on behalf of the people who allow it.
        {canApprove ? " You can approve apps in this workspace." : " A workspace admin activates new apps."}
      </p>
      {error && <p className="mb-4 text-sm text-rose-700 font-mono">{error}</p>}

      {created && (
        <div className="mb-8 border border-accent/40 bg-accent-muted rounded p-4">
          <p className="text-sm text-ink mb-2">
            Created <span className="font-semibold">{created.app.name}</span>. Client ID:{" "}
            <code className="font-mono">{created.app.id}</code>
          </p>
          {created.clientSecret && <SecretReveal secret={created.clientSecret} />}
          {created.app.status === "suspended" && (
            <p className="text-xs text-muted mt-2">It stays suspended until a workspace admin activates it.</p>
          )}
        </div>
      )}

      <form onSubmit={(e) => void submit(e)} className="mb-10 border border-rule rounded p-4 space-y-3">
        <h2 className="text-sm font-semibold text-ink">New app</h2>
        <label className="block text-sm">
          Name
          <input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} className={input} />
        </label>
        <label className="block text-sm">
          Type
          <select
            value={form.type}
            onChange={(e) => setForm({ ...form, type: e.target.value as SpaceAppType })}
            className={input}
          >
            <option value="confidential">Confidential — runs on a server, has a client secret</option>
            <option value="public">Public — browser or mobile app, no secret, PKCE only</option>
          </select>
        </label>
        <label className="block text-sm">
          Redirect URIs <span className="text-muted">(one per line, exact match, https)</span>
          <textarea
            rows={2}
            value={form.redirectUris}
            onChange={(e) => setForm({ ...form, redirectUris: e.target.value })}
            placeholder="https://app.example.com/oauth/callback"
            className={codeInput}
          />
        </label>
        <label className="block text-sm">
          Scopes the app may request <span className="text-muted">(space separated)</span>
          <input value={form.scopes} onChange={(e) => setForm({ ...form, scopes: e.target.value })} className={codeInput} />
          <span className="block text-xs text-muted mt-1">
            Available: tools:read, server:&lt;id&gt;, tool:&lt;server&gt;.&lt;tool&gt;, effect:read, effect:write, effect:destructive
          </span>
        </label>
        <button
          type="submit"
          disabled={busy}
          className="bg-accent text-white px-4 py-2 rounded text-sm font-medium hover:bg-accent-hover disabled:opacity-40"
        >
          Create app
        </button>
      </form>

      {apps === null ? (
        <p className="text-sm text-muted font-mono">Loading…</p>
      ) : apps.length === 0 ? (
        <p className="text-sm text-muted font-mono">No apps yet.</p>
      ) : (
        <div className="overflow-x-auto"><table className="w-full min-w-[32rem] text-sm border border-rule">
          <thead>
            <tr className="border-b border-rule text-left text-sm font-semibold text-ink">
              <th className="px-3 py-2">Name</th>
              <th className="px-3 py-2">Type</th>
              <th className="px-3 py-2">Status</th>
              <th className="px-3 py-2">Destructive</th>
            </tr>
          </thead>
          <tbody>
            {apps.map((a) => (
              <tr key={a.id} className="border-b border-rule">
                <td className="px-3 py-2">
                  <Link href={`/space/apps/${a.id}`} className="text-accent hover:underline">
                    {a.name}
                  </Link>
                </td>
                <td className="px-3 py-2 font-mono">{a.type}</td>
                <td className={`px-3 py-2 font-mono ${a.status === "active" ? "text-emerald-700" : "text-muted"}`}>{a.status}</td>
                <td className="px-3 py-2 font-mono text-muted">{a.requiresApproval ? "not allowed" : "allowed"}</td>
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
    </section>
  );
}
