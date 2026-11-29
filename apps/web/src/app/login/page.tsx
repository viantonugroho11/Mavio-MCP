import { API_URL, listAuthProviders } from "@/lib/api";
import { LocalLoginForm } from "@/components/local-login-form";
import { loginErrorMessage } from "@/lib/login-errors";

export const dynamic = "force-dynamic";

/** Multi-user sign-in. Stands alone: no navigation before sign-in. */
export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ return_to?: string; error?: string }>;
}): Promise<JSX.Element> {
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
      <section className="bg-ink text-ground px-8 py-10 lg:px-14 lg:py-14 flex flex-col">
        <div className="flex items-center gap-2.5">
          <svg width="26" height="26" viewBox="0 0 22 22" aria-hidden="true">
            <circle cx="7" cy="11" r="5" fill="none" stroke="currentColor" strokeWidth="2" />
            <circle cx="7" cy="11" r="1.75" fill="#5FC3BE" />
            <path d="M12 11h4.5a3.5 3.5 0 0 0 3.5-3.5V3" fill="none" stroke="#5FC3BE" strokeWidth="2" strokeLinecap="round" />
          </svg>
          <span className="text-xl font-bold tracking-tight">Mavio</span>
        </div>
        <div className="mt-16 lg:mt-auto max-w-md">
          <p className="text-[2rem] lg:text-[2.5rem] leading-[1.1] font-bold tracking-tight">
            Every tool your agents use, behind one endpoint.
          </p>
          <p className="mt-5 text-[1.0625rem] leading-relaxed text-ground/70">
            Mavio connects your APIs, databases and MCP servers, checks who may call what, and records every call.
          </p>
        </div>
      </section>

      <section className="flex items-center px-6 py-12 lg:px-16 bg-ground">
        <div className="w-full max-w-sm mx-auto lg:mx-0">
          <h1 className="text-2xl font-bold tracking-tight text-ink">Sign in</h1>
          <p className="mt-1.5 text-muted">Use the account your workspace admin gave you.</p>

          {signInError && (
            <p role="alert" className="mt-6 rounded border border-danger/30 bg-danger-muted px-4 py-3 text-sm text-danger">
              {signInError}
            </p>
          )}

          {error && (
            <p role="alert" className="mt-6 rounded border border-danger/30 bg-danger-muted px-4 py-3 text-sm text-danger">
              Couldn’t reach the Mavio server. Check that it’s running at {API_URL}, then reload this page.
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
                      href={`${API_URL}${p.loginUrl}?return_to=${encodeURIComponent(returnTo)}`}
                      className="flex items-center justify-center w-full rounded border border-rule bg-panel px-4 py-2.5 text-[0.9375rem] font-medium text-ink hover:border-ink/40 transition-colors"
                    >
                      {p.displayName}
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
