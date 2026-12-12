import { defaultApiUrl } from "../home.js";
import type { Command } from "commander";
import kleur from "kleur";
import { request } from "undici";

interface TransportOpts {
  stdio?: string;
  http?: string;
  sse?: string;
  auth?: string;
}

/** Imports wait for admin approval (ADR-021) unless the server auto-approved them. */
function reportImport(id: string, body: { approvalStatus?: string; toolCount?: number }): void {
  if (body.approvalStatus === "pending") {
    console.log(kleur.green("✓"), `imported ${id}; waiting for approval`);
    console.log(`  Approve it: ${kleur.cyan(`mavio import approve ${id}`)}  (or in the console under Imports)`);
    return;
  }
  const tools = typeof body.toolCount === "number" ? ` with ${body.toolCount} tools` : "";
  console.log(kleur.green("✓"), `imported ${id}${tools}`);
}

async function adminCall(api: string, key: string, method: string, path: string): Promise<unknown> {
  const res = await request(`${api}${path}`, {
    method: method as "GET" | "POST",
    headers: key ? { authorization: `Bearer ${key}` } : {},
  });
  const text = await res.body.text();
  const body = text ? (JSON.parse(text) as unknown) : null;
  if (res.statusCode >= 400) {
    console.error(kleur.red(`error ${res.statusCode}:`), body);
    process.exit(1);
  }
  return body;
}

function buildMcpTransport(opts: TransportOpts): Record<string, unknown> {
  const auth = opts.auth ? { type: "bearer" as const, secretRef: opts.auth } : undefined;
  if (opts.stdio) {
    const parts = opts.stdio.split(/\s+/).filter(Boolean);
    const [command, ...args] = parts;
    if (!command) throw new Error("--stdio requires command");
    return { type: "stdio", command, args };
  }
  if (opts.http) return { type: "http", baseUrl: opts.http, ...(auth ? { auth } : {}) };
  if (opts.sse) return { type: "sse", url: opts.sse, ...(auth ? { auth } : {}) };
  throw new Error("one of --stdio, --http, --sse is required");
}

export function registerImport(program: Command): void {
  const cmd = program.command("import").description("Import external sources as MCP servers");

  cmd
    .command("sql")
    .description("Introspect a SQL database (postgres, mysql, sqlite) and register it as an MCP server")
    .requiredOption("--id <id>", "server id")
    .option("--dialect <dialect>", "postgres | mysql | sqlite", "postgres")
    .requiredOption("--dsn <dsn>", "postgres://user:pass@host:port/db, mysql://user:pass@host:port/db or sqlite:///path/file.db")
    .option("--tables <list>", "comma-separated allowlist (default: all)")
    .option("--read-only", "read-only mode", true)
    .option("--workspace <ws>", "workspace id", "default")
    .option("--project <proj>", "project id", "sandbox")
    .option("--api <url>", "Mavio admin API base URL", defaultApiUrl())
    .option("--key <key>", "admin API key")
    .action(async (opts: Record<string, string | boolean>) => {
      const key = (opts.key as string | undefined) ?? process.env.MAVIO_ADMIN_API_KEY ?? "";
      const tables = typeof opts.tables === "string" ? opts.tables.split(",").map((s) => s.trim()) : undefined;
      const res = await request(`${opts.api as string}/api/imports/sql`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({
          id: opts.id,
          workspaceId: opts.workspace,
          projectId: opts.project,
          dialect: opts.dialect,
          dsn: opts.dsn,
          allowedTables: tables,
          readOnly: opts.readOnly !== false,
        }),
      });
      const body = (await res.body.json()) as { ok?: boolean; toolCount?: number; tables?: string[] };
      if (res.statusCode >= 400) {
        console.error(kleur.red("import failed:"), body);
        process.exit(1);
      }
      reportImport(opts.id as string, body);
    });

  const nosqlCommand = (name: string, description: string, extra: (c: Command) => Command, path: string, body: (opts: Record<string, string | boolean>) => Record<string, unknown>) => {
    const c = cmd.command(name).description(description).requiredOption("--id <id>", "server id");
    extra(c)
      .option("--workspace <ws>", "workspace id", "default")
      .option("--project <proj>", "project id", "sandbox")
      .option("--api <url>", "Mavio admin API base URL", defaultApiUrl())
      .option("--key <key>", "admin API key")
      .action(async (opts: Record<string, string | boolean>) => {
        const key = (opts.key as string | undefined) ?? process.env.MAVIO_ADMIN_API_KEY ?? "";
        const res = await request(`${opts.api as string}/api/imports/${path}`, {
          method: "POST",
          headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
          body: JSON.stringify({
            id: opts.id,
            workspaceId: opts.workspace,
            projectId: opts.project,
            ...body(opts),
          }),
        });
        const json = (await res.body.json()) as { approvalStatus?: string; toolCount?: number; message?: string };
        if (res.statusCode >= 400) {
          console.error(kleur.red("import failed:"), json);
          process.exit(1);
        }
        reportImport(opts.id as string, json);
      });
    return c;
  };

  nosqlCommand(
    "mongodb",
    "Introspect a MongoDB database and register find/count tools per collection (read-only)",
    (c) =>
      c
        .requiredOption("--uri <uri>", "mongodb://user:pass@host:27017/db")
        .option("--database <db>", "database name (default: from uri)")
        .option("--collections <list>", "comma-separated allowlist (default: all)"),
    "mongodb",
    (o) => ({
      uri: o.uri,
      database: o.database || undefined,
      allowedCollections: typeof o.collections === "string" ? o.collections.split(",").map((s) => s.trim()) : undefined,
    }),
  );

  nosqlCommand(
    "redis",
    "Register a Redis server with get and scan tools (read-only)",
    (c) => c.requiredOption("--url <url>", "redis://user:pass@host:6379/0"),
    "redis",
    (o) => ({ url: o.url }),
  );

  nosqlCommand(
    "kafka",
    "Register a Kafka cluster with list-topics and read-topic tools (read-only)",
    (c) =>
      c
        .requiredOption("--brokers <list>", "comma-separated host:port list")
        .option("--topics <list>", "comma-separated topic allowlist (default: all)"),
    "kafka",
    (o) => ({
      brokers: String(o.brokers).split(",").map((s) => s.trim()),
      allowedTopics: typeof o.topics === "string" ? o.topics.split(",").map((s) => s.trim()) : undefined,
    }),
  );

  cmd
    .command("graphql")
    .description("Introspect a GraphQL endpoint and register it as an MCP server")
    .requiredOption("--id <id>")
    .requiredOption("--endpoint <url>")
    .option("--workspace <ws>", "workspace id", "default")
    .option("--project <proj>", "project id", "sandbox")
    .option("--api <url>", "Mavio admin API base URL", defaultApiUrl())
    .option("--key <key>", "admin API key")
    .action(async (opts: Record<string, string>) => {
      const key = opts.key ?? process.env.MAVIO_ADMIN_API_KEY ?? "";
      const res = await request(`${opts.api}/api/imports/graphql`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({
          id: opts.id,
          workspaceId: opts.workspace,
          projectId: opts.project,
          endpoint: opts.endpoint,
        }),
      });
      const body = (await res.body.json()) as { ok?: boolean; toolCount?: number };
      if (res.statusCode >= 400) {
        console.error(kleur.red("import failed:"), body);
        process.exit(1);
      }
      reportImport(String(opts.id), body);
    });

  cmd
    .command("mcp")
    .description("Mirror an existing MCP server (stdio/http/sse) as a Mavio-managed server")
    .requiredOption("--id <id>")
    .option("--stdio <cmd>", "stdio command (space-separated argv)")
    .option("--http <url>", "http transport baseUrl")
    .option("--sse <url>", "sse transport url")
    .option("--name <name>", "server display name")
    .option("--auth <secretRef>", "bearer secret ref (e.g. secret://TOKEN_ENV)")
    .option("--workspace <ws>", "workspace id", "default")
    .option("--project <proj>", "project id", "sandbox")
    .option("--api <url>", "Mavio admin API base URL", defaultApiUrl())
    .option("--key <key>", "admin API key")
    .action(async (opts: Record<string, string | undefined>) => {
      const key = opts.key ?? process.env.MAVIO_ADMIN_API_KEY ?? "";
      const transport = buildMcpTransport(opts);
      const res = await request(`${opts.api}/api/imports/mcp`, {
        method: "POST",
        headers: { "content-type": "application/json", ...(key ? { authorization: `Bearer ${key}` } : {}) },
        body: JSON.stringify({
          id: opts.id,
          workspaceId: opts.workspace,
          projectId: opts.project,
          name: opts.name,
          transport,
        }),
      });
      const body = (await res.body.json()) as { ok?: boolean; toolCount?: number; serverName?: string };
      if (res.statusCode >= 400) {
        console.error(kleur.red("import failed:"), body);
        process.exit(1);
      }
      reportImport(String(opts.id), body);
    });

  cmd
    .command("openapi")
    .description("Import an OpenAPI spec")
    .requiredOption("--id <id>", "server id")
    .option("--url <url>", "OpenAPI document URL")
    .option("--path <path>", "OpenAPI document local path")
    .option("--base-url <baseUrl>", "override base URL if spec has no servers[]")
    .option("--workspace <ws>", "workspace id", "default")
    .option("--project <proj>", "project id", "sandbox")
    .option("--api <url>", "Mavio admin API base URL", defaultApiUrl())
    .option("--key <key>", "admin API key (or env MAVIO_ADMIN_API_KEY)")
    .action(async (opts: Record<string, string>) => {
      const key = opts.key ?? process.env.MAVIO_ADMIN_API_KEY ?? "";
      const res = await request(`${opts.api}/api/imports/openapi`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(key ? { authorization: `Bearer ${key}` } : {}),
        },
        body: JSON.stringify({
          id: opts.id,
          workspaceId: opts.workspace,
          projectId: opts.project,
          url: opts.url,
          path: opts.path,
          baseUrl: opts.baseUrl,
        }),
      });
      const body = (await res.body.json()) as { ok?: boolean; toolCount?: number; message?: string };
      if (res.statusCode >= 400) {
        console.error(kleur.red("import failed:"), body);
        process.exit(1);
      }
      reportImport(String(opts.id), body);
    });

  cmd
    .command("pending")
    .description("List imports waiting for approval")
    .option("--api <url>", "Mavio admin API base URL", defaultApiUrl())
    .option("--key <key>", "admin API key (or env MAVIO_ADMIN_API_KEY)")
    .action(async (opts: { api: string; key?: string }) => {
      const rows = (await adminCall(opts.api, opts.key ?? process.env.MAVIO_ADMIN_API_KEY ?? "", "GET", "/api/imports/pending")) as Array<{ id: string; sourceType: string; workspaceId: string }>;
      if (rows.length === 0) {
        console.log("No imports waiting for approval.");
        return;
      }
      for (const r of rows) console.log(`${kleur.bold(r.id)}  ${kleur.dim(`${r.sourceType} · ${r.workspaceId}`)}`);
    });

  for (const decision of ["approve", "reject"] as const) {
    cmd
      .command(`${decision} <id>`)
      .description(decision === "approve" ? "Approve an import so it becomes routable" : "Reject an import")
      .option("--api <url>", "Mavio admin API base URL", defaultApiUrl())
      .option("--key <key>", "admin API key (or env MAVIO_ADMIN_API_KEY)")
      .action(async (id: string, opts: { api: string; key?: string }) => {
        await adminCall(opts.api, opts.key ?? process.env.MAVIO_ADMIN_API_KEY ?? "", "POST", `/api/imports/${encodeURIComponent(id)}/${decision}`);
        console.log(kleur.green("✓"), `${decision === "approve" ? "approved" : "rejected"} ${id}`);
      });
  }
}
