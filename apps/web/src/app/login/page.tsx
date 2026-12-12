import type React from "react";
import { apiUrl, listAuthProviders } from "@/lib/api";
import { LocalLoginForm } from "@/components/local-login-form";
import { loginErrorMessage } from "@/lib/login-errors";

export const dynamic = "force-dynamic";

/** Multi-user sign-in. Stands alone: no navigation before sign-in. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ return_to?: string; error?: string }>;
}): Promise<React.JSX.Element> {
  let providers: Awaited<ReturnType<typeof listAuthProviders>> = [];
  let error: string | null = null;
  try {
    providers = await listAuthProviders();
  } catch (err) {
    error = err instanceof Error ? err.message : String(err);
  }
  const { return_to, error: errorCode } = await searchParams;
  const signInError = loginErrorMessage(errorCode);
  const returnTo = return_to ?? "/";
  const local = providers.filter((p) => p.type === "local");
  const sso = providers.filter((p) => p.type !== "local");

  return (
    <div className="min-h-screen grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <section className="flex flex-col border-b border-rule bg-rail px-8 py-10 text-ink lg:border-b-0 lg:border-r lg:px-14 lg:py-14">
        <div className="flex items-center gap-2.5">
          <svg width="26" height="26" viewBox="0 0 22 22" aria-hidden="true">
            <circle cx="7" cy="11" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
            <circle cx="7" cy="11" r="1.75" className="fill-accent" />
            <path d="M12 11h4.5a3.5 3.5 0 0 0 3.5-3.5V3" fill="none" className="stroke-accent" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span className="text-xl font-bold tracking-tight">Mavio</span>
        </div>
        <div className="mt-16 lg:mt-auto max-w-md">
          <p className="text-[2rem] lg:text-[2.5rem] leading-[1.1] font-bold tracking-tight">
            Every tool your agents use, behind one endpoint.
          </p>
          <p className="mt-5 text-[1.0625rem] leading-relaxed text-muted">
            Mavio connects your APIs, databases and MCP servers, checks who may call what, and records every call.
          </p>
        </div>
      </section>

      <section className="flex items-center bg-ground px-6 py-12 lg:px-16">
        <div className="w-full max-w-sm mx-auto lg:mx-0">
          <h1 className="text-xl font-semibold tracking-tight text-ink">Sign in</h1>
          <p className="mt-1.5 text-muted">Use the account your workspace admin gave you.</p>

          {signInError && (
            <p role="alert" className="mt-6 rounded border border-danger/30 bg-danger-muted px-4 py-3 text-sm text-danger">
              {signInError}
            </p>
          )}

          {error && (
            <p role="alert" className="mt-6 rounded border border-danger/30 bg-danger-muted px-4 py-3 text-sm text-danger">
              Couldn’t reach the Mavio server. Check that it’s running at {apiUrl()}, then reload this page.
            </p>
          )}

          {!error && providers.length === 0 && (
            <p className="mt-6 rounded border border-rule bg-panel px-4 py-3 text-sm text-muted">
              No sign-in method is set up yet. An admin can add local users with{" "}
              <code className="font-mono text-[0.8125rem] text-ink">POST /api/auth/local/users</code>, or run Mavio
              with <code className="font-mono text-[0.8125rem] text-ink">MAVIO_AUTH_MODE=single</code> to skip sign-in.
            </p>
          )}

          {local.length > 0 && (
            <div className="mt-8">
              <LocalLoginForm returnTo={returnTo} />
            </div>
          )}

          {sso.length > 0 && (
            <div className="mt-8">
              {local.length > 0 && <p className="text-sm text-muted mb-3">Or continue with</p>}
              <ul className="space-y-2">
                {sso.map((p) => (
                  <li key={p.id}>
                    <a
                      href={`${apiUrl()}${p.loginUrl}?return_to=${encodeURIComponent(returnTo)}`}
                      className="flex w-full items-center justify-center gap-3 rounded border border-rule-strong bg-raised px-4 py-2.5 text-sm font-medium text-ink transition-colors hover:border-subtle"
                    >
                      {p.brand === "google" ? (
                        <>
                          <GoogleMark />
                          Continue with Google
                        </>
                      ) : (
                        <>Continue with {p.displayName}</>
                      )}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

/** Google's "G" mark, as required on Google sign-in buttons. */
function GoogleMark(): React.JSX.Element {
  return (
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
