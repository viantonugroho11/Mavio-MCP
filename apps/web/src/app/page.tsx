import Link from "next/link";
import { cookies } from "next/headers";
import { apiUrl, ApiStatusError, listServers, type ServerRow } from "@/lib/api";

export const dynamic = "force-dynamic";

const STATUS: Record<string, { lamp: string; label: string }> = {
  healthy: { lamp: "lamp-on", label: "Healthy" },
  degraded: { lamp: "lamp-warn", label: "Degraded" },
  down: { lamp: "lamp-off", label: "Down" },
  unknown: { lamp: "lamp-idle", label: "Not checked yet" },
};

const SOURCE_LABEL: Record<string, string> = {
  openapi: "OpenAPI",
  sql: "SQL database",
  graphql: "GraphQL",
  mcp: "MCP server",
};

function sourceLabel(s: ServerRow): string {
  return SOURCE_LABEL[s.sourceType] ?? s.sourceType;
}

/** One line that shows what Mavio is doing right now: agents → endpoint → servers. */
function RouteStrip({ total, healthy }: { total: number; healthy: number }): JSX.Element {
  const endpoint = `${apiUrl().replace(/^https?:\/\//, "")}/mcp`;
  return (
    <figure aria-label="How calls flow through Mavio" className="mt-6 flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.9375rem]">
      <span className="text-muted">Your agents</span>
      <Cable />
      <span className="rounded border border-rule bg-panel px-2.5 py-1 font-mono text-[0.8125rem] text-ink">{endpoint}</span>
      <Cable />
      <span className="text-ink">
        <span className="font-semibold">{total}</span> {total === 1 ? "server" : "servers"}
        {total > 0 && <span className="text-muted">, {healthy} healthy</span>}
      </span>
    </figure>
  );
}

function Cable(): JSX.Element {
  return (
    <svg width="36" height="10" viewBox="0 0 36 10" aria-hidden="true" className="text-accent shrink-0">
      <path d="M0 5h30" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="31" cy="5" r="3" fill="currentColor" />
    </svg>
  );
}

export default async function ServersPage(): Promise<JSX.Element> {
  let servers: ServerRow[] = [];
  let error: string | null = null;
  try {
    const cookie = (await cookies()).toString();
    servers = await listServers({ cookie: cookie || undefined });
  } catch (err) {
    if (err instanceof ApiStatusError && (err.status === 401 || err.status === 403)) {
      error = "Your account can’t view servers. Ask a workspace admin for the viewer role or higher.";
    } else {
      error = `Couldn’t load servers from ${apiUrl()}. Check that the Mavio server is running, then reload.`;
    }
  }
  const healthy = servers.filter((s) => s.status === "healthy").length;

  return (
    <section>
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[2rem] leading-tight font-bold tracking-tight text-ink">Servers</h1>
          <p className="mt-1 text-muted max-w-prose">Every source your agents can reach through Mavio.</p>
        </div>
        <Link
          href="/imports"
          className="rounded bg-accent px-4 py-2 text-[0.9375rem] font-semibold text-white hover:bg-accent-hover transition-colors"
        >
          Add a source
        </Link>
      </header>

      {!error && <RouteStrip total={servers.length} healthy={healthy} />}

      {error && (
        <p role="alert" className="mt-8 rounded border border-danger/30 bg-danger-muted px-4 py-3 text-sm text-danger">
          {error}
        </p>
      )}

      {!error && servers.length === 0 && (
        <div className="mt-10 border-t border-rule pt-8 max-w-prose">
          <h2 className="text-lg font-semibold text-ink">Connect your first source</h2>
          <p className="mt-1.5 text-muted">
            Point Mavio at an OpenAPI spec, a Postgres database, a GraphQL endpoint or an existing MCP server. Its
            operations become tools your agents can call.
          </p>
          <Link
            href="/imports"
            className="mt-5 inline-block rounded bg-accent px-4 py-2 text-[0.9375rem] font-semibold text-white hover:bg-accent-hover transition-colors"
          >
            Add a source
          </Link>
        </div>
      )}

      {servers.length > 0 && (
        <ul className="mt-8 border-t border-rule">
          {servers.map((s) => {
            const st = STATUS[s.status ?? "unknown"] ?? STATUS.unknown!;
            const pending = s.approvalStatus && s.approvalStatus !== "approved";
            return (
              <li key={s.id} className="border-b border-rule">
                <Link
                  href={`/servers/${encodeURIComponent(s.id)}`}
                  className="group grid grid-cols-[auto_1fr_auto] items-center gap-x-4 gap-y-1 px-1 py-4 hover:bg-panel transition-colors"
                >
                  <span className={`lamp ${st.lamp}`} role="img" aria-label={st.label} />
                  <span className="min-w-0">
                    <span className="flex flex-wrap items-baseline gap-x-3">
                      <span className="font-mono text-[0.9375rem] font-medium text-ink group-hover:text-accent">{s.id}</span>
                      {s.name && s.name !== s.id && <span className="text-muted truncate">{s.name}</span>}
                    </span>
                    <span className="block text-sm text-muted">
                      {sourceLabel(s)} over {s.transport.type}
                      {pending && (
                        <span className="ml-2 text-warning font-medium">
                          {s.approvalStatus === "rejected" ? "Rejected" : "Waiting for approval"}
                        </span>
                      )}
                    </span>
                  </span>
                  <span className="text-sm text-muted text-right">{st.label}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
