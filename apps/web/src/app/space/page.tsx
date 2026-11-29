"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { describeScope, listMyGrants, revokeMyGrant, type MyGrant } from "@/lib/space-api";

/** "My apps": apps the signed-in user has allowed to act for them. */
export default function MyAppsPage(): JSX.Element {
  const [grants, setGrants] = useState<MyGrant[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const refresh = async (): Promise<void> => {
    try {
      setGrants((await listMyGrants()).grants);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    void refresh();
  }, []);

  async function revoke(g: MyGrant): Promise<void> {
    if (!window.confirm(`Remove access for ${g.app?.name ?? "this app"}? It will stop working until you allow it again.`)) return;
    setBusy(g.id);
    setError(null);
    try {
      await revokeMyGrant(g.id);
      await refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  return (
    <section>
      <div className="flex items-baseline justify-between mb-6">
        <h1 className="text-[2rem] leading-tight font-bold tracking-tight">My apps</h1>
        <Link href="/space/apps" className="text-sm text-accent hover:underline">
          Manage apps you build
        </Link>
      </div>
      <p className="text-sm text-muted mb-6">Apps you allowed to use Mavio tools on your behalf.</p>
      {error && <p className="mb-4 text-sm text-rose-700 font-mono">{error}</p>}
      {grants === null ? (
        <p className="text-sm text-muted font-mono">Loading…</p>
      ) : grants.length === 0 ? (
        <p className="text-sm text-muted font-mono">You haven’t allowed any apps yet.</p>
      ) : (
        <ul className="space-y-3">
          {grants.map((g) => (
            <li key={g.id} className="border border-rule rounded p-4 flex items-start justify-between gap-4">
              <div>
                <p className="font-medium text-ink">
                  {g.app?.name ?? g.appId}
                  {g.app?.status === "suspended" && (
                    <span className="ml-2 text-xs text-rose-700">suspended</span>
                  )}
                </p>
                <p className="text-xs text-muted font-mono mb-2">Allowed {new Date(g.grantedAt).toLocaleString()}</p>
                <ul className="text-sm text-muted space-y-0.5">
                  {g.scopes.map((s) => (
                    <li key={s}>{describeScope(s)}</li>
                  ))}
                </ul>
              </div>
              <button
                type="button"
                disabled={busy === g.id}
                onClick={() => void revoke(g)}
                className="border border-rule px-3 py-1 rounded text-xs text-ink hover:border-rose-400 hover:text-rose-700 disabled:opacity-40 shrink-0"
              >
                Remove access
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
