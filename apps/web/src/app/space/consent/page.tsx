"use client";

import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { decideConsent, describeConsent, describeScope, type ConsentInfo } from "@/lib/space-api";

const PASS_THROUGH = [
  "response_type",
  "client_id",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
] as const;

function ConsentScreen(): JSX.Element {
  const params = useSearchParams();
  const [info, setInfo] = useState<ConsentInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const oauthParams: Record<string, string> = {};
  for (const k of PASS_THROUGH) {
    const v = params.get(k);
    if (v !== null) oauthParams[k] = v;
  }
  const query = `?${new URLSearchParams(oauthParams).toString()}`;

  useEffect(() => {
    describeConsent(query)
      .then((r) => {
        // A request the app got wrong goes back to the app with an error.
        if ("redirect" in r) window.location.href = r.redirect;
        else setInfo(r);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query]);

  async function decide(decision: "approve" | "deny"): Promise<void> {
    setBusy(true);
    setError(null);
    try {
      const { redirect } = await decideConsent(oauthParams, decision);
      window.location.href = redirect;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="border border-rule rounded p-6">
        <h1 className="text-[2rem] leading-tight font-bold tracking-tight mb-3">Can’t continue</h1>
        <p className="text-sm text-rose-700 font-mono">{error}</p>
        <p className="text-sm text-muted mt-3">Go back to the app and try again. If it keeps happening, contact the app’s developer.</p>
      </div>
    );
  }
  if (!info) return <p className="text-sm text-muted font-mono">Loading…</p>;

  const destructive = info.scopes.includes("effect:destructive");
  const redirectHost = (() => {
    try {
      return new URL(info.redirect_uri).host;
    } catch {
      return info.redirect_uri;
    }
  })();

  return (
    <div className="border border-rule rounded p-6 bg-panel">
            <h1 className="text-[2rem] leading-tight font-bold tracking-tight mb-1">
        Allow <span className="not-italic font-semibold">{info.app.name}</span> to use your tools?
      </h1>
      <p className="text-sm text-muted mb-6">
        It will act as you, and can never do more than your own account can.
      </p>

      <h2 className="text-sm font-semibold text-ink mb-2">It is asking to</h2>
      <ul className="mb-6 space-y-2">
        {info.scopes.map((s) => (
          <li key={s} className="flex items-baseline gap-3 text-sm">
            <span className={s === "effect:destructive" ? "text-rose-700" : "text-accent"}>●</span>
            <span className="text-ink">{describeScope(s)}</span>
            <code className="text-xs text-muted font-mono">{s}</code>
          </li>
        ))}
      </ul>

      {destructive && (
        <p className="mb-6 text-sm border border-rose-300 bg-rose-50 text-rose-800 rounded px-3 py-2">
          This app can delete data or take actions that cannot be undone on your behalf.
        </p>
      )}

      <p className="text-xs text-muted font-mono mb-6">
        After you choose, you’ll go back to <span className="text-ink">{redirectHost}</span>. You can remove this access
        anytime from Apps in the Mavio console.
      </p>

      <div className="flex gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("approve")}
          className="bg-accent text-white px-4 py-2 rounded text-sm font-medium hover:bg-accent-hover disabled:opacity-40"
        >
          Allow
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void decide("deny")}
          className="border border-rule px-4 py-2 rounded text-sm text-ink hover:border-ink/30 disabled:opacity-40"
        >
          Deny
        </button>
      </div>
    </div>
  );
}

export default function ConsentPage(): JSX.Element {
  return (
    <section className="max-w-xl mx-auto">
      <Suspense fallback={<p className="text-sm text-muted font-mono">Loading…</p>}>
        <ConsentScreen />
      </Suspense>
    </section>
  );
}
