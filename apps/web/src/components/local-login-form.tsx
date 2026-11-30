"use client";
import { useState } from "react";
import { apiUrl } from "@/lib/api";

export function LocalLoginForm({ returnTo }: { returnTo: string }): JSX.Element {
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    setError(null);
    setPending(true);
    try {
      const res = await fetch(`${apiUrl()}/auth/local/login`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ username, password, returnTo }),
      });
      const json = (await res.json()) as { ok?: boolean; returnTo?: string; message?: string };
      if (!res.ok) {
        setError(res.status === 401 ? "That username and password don’t match. Check both and try again." : (json.message ?? "Sign-in failed. Try again."));
        return;
      }
      window.location.href = json.returnTo ?? "/";
    } catch {
      setError("Couldn’t reach the Mavio server. Check your connection and try again.");
    } finally {
      setPending(false);
    }
  };

  const field =
    "mt-1.5 w-full rounded border border-rule bg-panel px-3 py-2.5 text-[0.9375rem] text-ink hover:border-ink/40 focus:border-accent transition-colors";

  return (
    <form onSubmit={submit} className="space-y-4">
      {error && (
        <p role="alert" className="rounded border border-danger/30 bg-danger-muted px-4 py-3 text-sm text-danger">
          {error}
        </p>
      )}
      <label className="block text-sm font-medium text-ink">
        Username
        <input
          type="text"
          autoComplete="username"
          required
          value={username}
          onChange={(e) => setUsername(e.target.value)}
          className={field}
        />
      </label>
      <label className="block text-sm font-medium text-ink">
        Password
        <input
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          className={field}
        />
      </label>
      <button
        type="submit"
        disabled={pending}
        className="w-full rounded bg-accent px-4 py-2.5 text-[0.9375rem] font-semibold text-white hover:bg-accent-hover transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {pending ? "Signing in…" : "Sign in"}
      </button>
    </form>
  );
}
