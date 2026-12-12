"use client";

import type React from "react";
import { Suspense, useEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { decideConsent, describeConsent, describeScope, type ConsentInfo } from "@/lib/space-api";
import { Button, Loading } from "@/components/ui";

const PASS_THROUGH = [
  "response_type",
  "client_id",
  "redirect_uri",
  "scope",
  "state",
  "code_challenge",
  "code_challenge_method",
] as const;

function ConsentScreen(): React.JSX.Element {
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
      <div className="rounded-lg border border-rule bg-panel p-6">
        <h1 className="mb-3 text-lg font-semibold">Can’t continue</h1>
        <p className="text-sm text-danger">{error}</p>
        <p className="text-sm text-muted mt-3">Go back to the app and try again. If it keeps happening, contact the app’s developer.</p>
      </div>
    );
  }
  if (!info) return <Loading />;

  const destructive = info.scopes.includes("effect:destructive");
  const redirectHost = (() => {
    try {
      return new URL(info.redirect_uri).host;
    } catch {
      return info.redirect_uri;
    }
  })();

  return (
    <div className="rounded-lg border border-rule bg-panel p-6">
      <Mark />
      <h1 className="mb-1 mt-5 text-lg font-semibold tracking-tight">
        Allow <span className="text-accent">{info.app.name}</span> to use your tools?
      </h1>
      <p className="text-sm text-muted mb-6">
        It will act as you, and can never do more than your own account can.
      </p>

      <h2 className="text-sm font-semibold text-ink mb-2">It is asking to</h2>
      <ul className="mb-6 space-y-2">
        {info.scopes.map((s) => (
          <li key={s} className="flex items-start gap-3 text-sm">
            <span aria-hidden="true" className={`lamp mt-1.5 ${s === "effect:destructive" ? "lamp-off" : "bg-accent"}`} />
            <span className="min-w-0">
              <span className="block text-ink">{describeScope(s)}</span>
              <code className="font-mono text-xs text-subtle">{s}</code>
            </span>
          </li>
        ))}
      </ul>

      {destructive && (
        <p role="alert" className="mb-6 rounded border border-danger/40 bg-danger-muted px-3 py-2 text-sm text-danger">
          This app can delete data or take actions that cannot be undone on your behalf.
        </p>
      )}

      <p className="mb-6 text-xs text-muted">
        After you choose, you’ll go back to <span className="text-ink">{redirectHost}</span>. You can remove this access
        anytime from My grants in the Mavio console.
      </p>

      <div className="flex gap-3">
        <Button variant="primary" disabled={busy} onClick={() => void decide("approve")}>
          Allow
        </Button>
        <Button disabled={busy} onClick={() => void decide("deny")}>
          Deny
        </Button>
      </div>
    </div>
  );
}

export default function ConsentPage(): React.JSX.Element {
  return (
    <section className="max-w-xl mx-auto">
      <Suspense fallback={<Loading />}>
        <ConsentScreen />
      </Suspense>
    </section>
  );
}

function Mark(): React.JSX.Element {
  return (
    <span className="flex items-center gap-2 text-sm font-bold text-ink">
      <svg width="18" height="18" viewBox="0 0 22 22" aria-hidden="true">
        <circle cx="7" cy="11" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
        <circle cx="7" cy="11" r="1.75" className="fill-accent" />
        <path d="M12 11h4.5a3.5 3.5 0 0 0 3.5-3.5V3" fill="none" className="stroke-accent" strokeWidth="2" strokeLinecap="round" />
      </svg>
      Mavio
    </span>
  );
}
