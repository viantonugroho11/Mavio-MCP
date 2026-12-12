"use client";

import type React from "react";
import Link from "next/link";
import { useState, type FormEvent, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import {
  importGraphqlEndpoint,
  importKafka,
  importMcp,
  importMongodb,
  importOpenApi,
  importRedis,
  importSql,
  type McpTransport,
} from "@/lib/api";
import { describeError } from "@/lib/use-async";
import type { UserCredentialSpec } from "@/lib/api";
import { Button, ErrorNote, Field, Notice, PageHeader, Panel } from "@/components/ui";

type Kind = "openapi" | "sql" | "graphql" | "mcp";

const KINDS: Array<{ value: Kind; label: string; detail: string }> = [
  { value: "openapi", label: "OpenAPI", detail: "Each operation in a spec becomes a tool." },
  { value: "sql", label: "Database", detail: "PostgreSQL, MySQL, SQLite, MongoDB, Redis or Kafka. Read-only by default." },
  { value: "graphql", label: "GraphQL", detail: "Queries and mutations from introspection." },
  { value: "mcp", label: "MCP server", detail: "Mirror an existing server over stdio, HTTP or SSE." },
];

// Imports land in the default workspace's sandbox project, as before the redesign.
const TARGET = { workspaceId: "default", projectId: "sandbox" } as const;

type Submit = (fn: () => Promise<string>) => void;

export default function ImportsPage(): React.JSX.Element {
  const router = useRouter();
  const [kind, setKind] = useState<Kind>("openapi");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  const submit: Submit = (fn) => {
    setError(null);
    setOk(null);
    setPending(true);
    fn()
      .then((msg) => {
        setOk(`${msg}. It is waiting for admin approval; opening the approval queue.`);
        setTimeout(() => router.push("/imports/pending"), 900);
      })
      .catch((e: unknown) => setError(describeError(e)))
      .finally(() => setPending(false));
  };

  return (
    <div>
      <PageHeader
        title="Add source"
        description="Register a source with Mavio. An admin approves it before agents can call its tools."
        actions={
          <Link href="/imports/pending" className="text-sm text-muted hover:text-ink">
            Pending approval
          </Link>
        }
      />

      <div className="grid gap-5 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <div role="radiogroup" aria-label="Source type" className="flex gap-2 overflow-x-auto lg:flex-col">
          {KINDS.map((k) => {
            const on = k.value === kind;
            return (
              <button
                key={k.value}
                type="button"
                role="radio"
                aria-checked={on}
                onClick={() => {
                  setKind(k.value);
                  setError(null);
                  setOk(null);
                }}
                className={`min-w-[11rem] rounded-lg border px-3 py-2.5 text-left transition-colors ${
                  on ? "border-accent/60 bg-accent-muted" : "border-rule bg-panel hover:border-rule-strong"
                }`}
              >
                <span className={`block text-sm font-medium ${on ? "text-ink" : "text-ink"}`}>{k.label}</span>
                <span className="mt-0.5 block text-xs text-muted">{k.detail}</span>
              </button>
            );
          })}
        </div>

        <Panel className="p-5">
          {kind === "openapi" && <OpenApiForm pending={pending} onSubmit={submit} />}
          {kind === "sql" && <SqlForm pending={pending} onSubmit={submit} />}
          {kind === "graphql" && <GraphqlForm pending={pending} onSubmit={submit} />}
          {kind === "mcp" && <McpForm pending={pending} onSubmit={submit} />}
          {(ok || error) && (
            <div className="mt-5">
              {ok && <Notice>{ok}</Notice>}
              {error && <ErrorNote>{error}</ErrorNote>}
            </div>
          )}
        </Panel>
      </div>
    </div>
  );
}

interface FormProps {
  pending: boolean;
  onSubmit: Submit;
}

function FormShell({
  onSubmit,
  pending,
  label,
  children,
}: {
  onSubmit: () => void;
  pending: boolean;
  label: string;
  children: ReactNode;
}): React.JSX.Element {
  return (
    <form
      className="grid max-w-2xl gap-4"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        onSubmit();
      }}
    >
      {children}
      <div>
        <Button type="submit" variant="primary" loading={pending}>
          {pending ? "Submitting" : label}
        </Button>
      </div>
    </form>
  );
}

function ServerIdField({ value, onChange }: { value: string; onChange: (v: string) => void }): React.JSX.Element {
  return (
    <Field label="Server id" hint="Prefix for its tools, as in id.tool_name. Must be unique.">
      <input value={value} onChange={(e) => onChange(e.target.value)} required placeholder="billing" className="field-mono max-w-xs" />
    </Field>
  );
}

function UpstreamField({ value, onChange }: { value: string; onChange: (v: string) => void }): React.JSX.Element {
  return (
    <Field label="Upstream OAuth provider (optional)" hint="Per-user token exchange, for example a Keycloak provider id.">
      <input value={value} onChange={(e) => onChange(e.target.value)} placeholder="keycloak-billing" className="field-mono" />
    </Field>
  );
}

/** Opt-in: every user brings their own key for this server instead of one shared by the admin. */
function UserKeyField({
  value,
  onChange,
}: {
  value: UserCredentialSpec | undefined;
  onChange: (v: UserCredentialSpec | undefined) => void;
}): React.JSX.Element {
  const on = value !== undefined;
  const [names, setNames] = useState("");
  return (
    <Field
      label="Per-user API key (optional)"
      hint="Each user enters their own key on the server's Connection tab. It is stored encrypted and used only for their calls."
    >
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked ? {} : undefined)} />
        Users supply their own key
      </label>
      {on && (
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <input
            value={value.label ?? ""}
            onChange={(e) => onChange({ ...value, label: e.target.value || undefined })}
            placeholder="Label, e.g. GitHub token"
            className="field-mono"
          />
          <input
            value={value.header ?? ""}
            onChange={(e) => onChange({ ...value, header: e.target.value || undefined })}
            placeholder="Header (default Authorization)"
            className="field-mono"
          />
          <input
            value={names}
            onChange={(e) => {
              setNames(e.target.value);
              const fields = e.target.value
                .split(",")
                .map((n) => n.trim())
                .filter(Boolean)
                .map((name) => ({ name, secret: !/(url|host|endpoint)$/i.test(name) }));
              onChange({ ...value, fields: fields.length ? fields : undefined });
            }}
            placeholder="Env vars (stdio) / headers, comma-separated"
            className="field-mono"
          />
        </div>
      )}
    </Field>
  );
}

/** Input for values that may hold credentials: hidden until asked. */
function SecretInput({
  value,
  onChange,
  placeholder,
  required,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
  required?: boolean;
}): React.JSX.Element {
  const [show, setShow] = useState(false);
  return (
    <div className="flex gap-2">
      <input
        type={show ? "text" : "password"}
        autoComplete="off"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        required={required}
        className="field-mono"
      />
      <Button size="md" onClick={() => setShow((s) => !s)} aria-pressed={show}>
        {show ? "Hide" : "Show"}
      </Button>
    </div>
  );
}

function OpenApiForm({ pending, onSubmit }: FormProps): React.JSX.Element {
  const [id, setId] = useState("");
  const [url, setUrl] = useState("");
  const [baseUrl, setBaseUrl] = useState("");
  const [upstream, setUpstream] = useState("");
  const [userKey, setUserKey] = useState<UserCredentialSpec | undefined>();
  return (
    <FormShell
      pending={pending}
      label="Import OpenAPI"
      onSubmit={() =>
        onSubmit(async () => {
          await importOpenApi({ id, ...TARGET, url, baseUrl, upstreamOAuthProvider: upstream || undefined, userCredential: userKey });
          return `Submitted ${id}`;
        })
      }
    >
      <ServerIdField value={id} onChange={setId} />
      <Field label="Spec URL" hint="JSON or YAML, OpenAPI 3.x.">
        <input type="url" value={url} onChange={(e) => setUrl(e.target.value)} required placeholder="https://petstore3.swagger.io/api/v3/openapi.json" className="field-mono" />
      </Field>
      <Field label="Base URL override (optional)" hint="Only needed when the spec has no servers list.">
        <input value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://api.example.com" className="field-mono" />
      </Field>
      <UpstreamField value={upstream} onChange={setUpstream} />
      <UserKeyField value={userKey} onChange={setUserKey} />
    </FormShell>
  );
}

const DB_OPTIONS = [
  { value: "postgres", label: "PostgreSQL", group: "sql", placeholder: "postgres://user:password@host:5432/db" },
  { value: "mysql", label: "MySQL", group: "sql", placeholder: "mysql://user:password@host:3306/db" },
  { value: "sqlite", label: "SQLite", group: "sql", placeholder: "sqlite:///absolute/path/to/file.db" },
  { value: "mongodb", label: "MongoDB", group: "mongodb", placeholder: "mongodb://user:password@host:27017/db" },
  { value: "redis", label: "Redis", group: "redis", placeholder: "redis://user:password@host:6379/0" },
  { value: "kafka", label: "Kafka", group: "kafka", placeholder: "" },
] as const;

type DbValue = (typeof DB_OPTIONS)[number]["value"];

function SqlForm({ pending, onSubmit }: FormProps): React.JSX.Element {
  const [id, setId] = useState("");
  const [dialect, setDialect] = useState<DbValue>("postgres");
  const [dsn, setDsn] = useState("");
  const [tables, setTables] = useState("");
  const [readOnly, setReadOnly] = useState(true);
  const [database, setDatabase] = useState("");
  const [collections, setCollections] = useState("");
  const [brokers, setBrokers] = useState("");
  const [topics, setTopics] = useState("");
  const current = DB_OPTIONS.find((o) => o.value === dialect) ?? DB_OPTIONS[0];
  const list = (text: string) => text.split(",").map((x) => x.trim()).filter(Boolean);

  return (
    <FormShell
      pending={pending}
      label={`Import ${current.label}`}
      onSubmit={() =>
        onSubmit(async () => {
          if (current.group === "sql") {
            const allowedTables = tables.trim() ? list(tables) : undefined;
            await importSql({ id, ...TARGET, dialect: dialect as "postgres" | "mysql" | "sqlite", dsn, allowedTables, readOnly });
          } else if (dialect === "mongodb") {
            await importMongodb({
              id,
              ...TARGET,
              uri: dsn,
              database: database.trim() || undefined,
              allowedCollections: collections.trim() ? list(collections) : undefined,
            });
          } else if (dialect === "redis") {
            await importRedis({ id, ...TARGET, url: dsn });
          } else {
            await importKafka({ id, ...TARGET, brokers: list(brokers), allowedTopics: topics.trim() ? list(topics) : undefined });
          }
          return `Submitted ${id}`;
        })
      }
    >
      <ServerIdField value={id} onChange={setId} />
      <Field label="Database">
        <select value={dialect} onChange={(e) => setDialect(e.target.value as DbValue)} className="field max-w-xs">
          {DB_OPTIONS.map((o) => (
            <option key={o.value} value={o.value}>
              {o.label}
            </option>
          ))}
        </select>
      </Field>

      {current.group === "sql" && (
        <>
          <Field
            label="Connection string"
            hint={dialect === "sqlite" ? "Path to the database file. Contains no password." : "Contains a password, so it is hidden by default."}
          >
            <SecretInput value={dsn} onChange={setDsn} required placeholder={current.placeholder} />
          </Field>
          <Field label="Allowed tables (optional)" hint="Comma separated. Leave empty to allow every table.">
            <input value={tables} onChange={(e) => setTables(e.target.value)} placeholder="users, orders" className="field-mono" />
          </Field>
          <label className="flex items-center gap-2 text-sm text-ink">
            <input type="checkbox" checked={readOnly} onChange={(e) => setReadOnly(e.target.checked)} />
            Read-only
            <span className="text-xs text-muted">Turn off only if agents must write to this database.</span>
          </label>
        </>
      )}

      {dialect === "mongodb" && (
        <>
          <Field label="Connection string" hint="Read-only: only find and count. Filters are equality only.">
            <SecretInput value={dsn} onChange={setDsn} required placeholder={current.placeholder} />
          </Field>
          <Field label="Database (optional)" hint="Leave empty to use the database in the connection string.">
            <input value={database} onChange={(e) => setDatabase(e.target.value)} placeholder="shop" className="field-mono" />
          </Field>
          <Field label="Allowed collections (optional)" hint="Comma separated. Leave empty to allow every collection.">
            <input value={collections} onChange={(e) => setCollections(e.target.value)} placeholder="orders, users" className="field-mono" />
          </Field>
        </>
      )}

      {dialect === "redis" && (
        <Field label="Connection string" hint="Read-only: get a key and scan keys. No writes.">
          <SecretInput value={dsn} onChange={setDsn} required placeholder={current.placeholder} />
        </Field>
      )}

      {dialect === "kafka" && (
        <>
          <Field label="Brokers" hint="Comma separated host:port list.">
            <input value={brokers} onChange={(e) => setBrokers(e.target.value)} required placeholder="kafka1:9092, kafka2:9092" className="field-mono" />
          </Field>
          <Field label="Allowed topics (optional)" hint="Comma separated. Leave empty to allow every topic. Read-only: reads the first N messages.">
            <input value={topics} onChange={(e) => setTopics(e.target.value)} placeholder="orders, payments" className="field-mono" />
          </Field>
        </>
      )}
    </FormShell>
  );
}

function GraphqlForm({ pending, onSubmit }: FormProps): React.JSX.Element {
  const [id, setId] = useState("");
  const [endpoint, setEndpoint] = useState("");
  return (
    <FormShell
      pending={pending}
      label="Import GraphQL"
      onSubmit={() =>
        onSubmit(async () => {
          await importGraphqlEndpoint({ id, ...TARGET, endpoint });
          return `Submitted ${id}`;
        })
      }
    >
      <ServerIdField value={id} onChange={setId} />
      <Field label="Endpoint" hint="Must allow introspection.">
        <input type="url" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} required placeholder="https://countries.trevorblades.com/graphql" className="field-mono" />
      </Field>
    </FormShell>
  );
}

function McpForm({ pending, onSubmit }: FormProps): React.JSX.Element {
  const [id, setId] = useState("");
  const [kind, setKind] = useState<"stdio" | "http" | "sse">("stdio");
  const [command, setCommand] = useState("");
  const [endpoint, setEndpoint] = useState("");
  const [headersText, setHeadersText] = useState("");
  const [envText, setEnvText] = useState("");
  const [secretRef, setSecretRef] = useState("");
  const [upstream, setUpstream] = useState("");
  const [userKey, setUserKey] = useState<UserCredentialSpec | undefined>();

  let envError: string | null = null;
  const env: Record<string, string> = {};
  for (const raw of envText.split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      envError = `Invalid line "${line}". Use KEY=VALUE.`;
      break;
    }
    env[line.slice(0, eq).trim()] = line.slice(eq + 1);
  }

  let headersError: string | null = null;
  if (headersText.trim()) {
    try {
      const h = JSON.parse(headersText) as unknown;
      if (!h || typeof h !== "object" || Array.isArray(h)) headersError = "Headers must be a JSON object.";
    } catch {
      headersError = "Not valid JSON.";
    }
  }

  return (
    <FormShell
      pending={pending}
      label="Import MCP server"
      onSubmit={() =>
        onSubmit(async () => {
          if (headersError) throw new Error(`Custom headers: ${headersError}`);
          if (envError) throw new Error(`Environment: ${envError}`);
          const auth = secretRef ? ({ type: "bearer", secretRef } as const) : undefined;
          const headers = headersText.trim() ? (JSON.parse(headersText) as Record<string, string>) : undefined;
          let transport: McpTransport;
          if (kind === "stdio") {
            const parts = command.trim().split(/\s+/);
            transport = {
              type: "stdio",
              command: parts[0] ?? "",
              args: parts.slice(1),
              env: Object.keys(env).length ? env : undefined,
            };
          } else if (kind === "http") {
            transport = { type: "http", baseUrl: endpoint, headers, auth };
          } else {
            transport = { type: "sse", url: endpoint, headers, auth };
          }
          await importMcp({ id, ...TARGET, transport, upstreamOAuthProvider: upstream || undefined, userCredential: userKey });
          return `Submitted ${id} (${kind})`;
        })
      }
    >
      <ServerIdField value={id} onChange={setId} />
      <Field label="Transport">
        <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)} className="field max-w-xs">
          <option value="stdio">stdio (child process)</option>
          <option value="http">Streamable HTTP</option>
          <option value="sse">SSE</option>
        </select>
      </Field>
      {kind === "stdio" ? (
        <Field label="Command" hint="Program and arguments, separated by spaces.">
          <input value={command} onChange={(e) => setCommand(e.target.value)} required placeholder="npx -y @modelcontextprotocol/server-filesystem /tmp" className="field-mono" />
        </Field>
      ) : null}
      {kind === "stdio" ? (
        <Field
          label="Environment variables (optional)"
          error={envError}
          hint="One KEY=VALUE per line. Stored with the source, so do not paste long-lived secrets here."
        >
          <textarea
            value={envText}
            onChange={(e) => setEnvText(e.target.value)}
            rows={3}
            spellCheck={false}
            placeholder={"GITHUB_TOKEN=ghp_example\nLOG_LEVEL=info"}
            className="field-mono resize-y"
          />
        </Field>
      ) : (
        <>
          <Field label={kind === "http" ? "Base URL" : "SSE URL"}>
            <input type="url" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} required placeholder="https://mcp.example.com/mcp" className="field-mono" />
          </Field>
          <Field
            label="Custom headers (optional)"
            error={headersError}
            hint="JSON object. Prefer a secret reference below over pasting keys here."
          >
            <textarea
              value={headersText}
              onChange={(e) => setHeadersText(e.target.value)}
              rows={3}
              spellCheck={false}
              placeholder={'{ "x-api-key": "secret://SEARCH_KEY" }'}
              className="field-mono resize-y"
            />
          </Field>
          <Field label="Bearer token secret reference (optional)" hint="A reference such as secret://NAME, not the token itself.">
            <input value={secretRef} onChange={(e) => setSecretRef(e.target.value)} placeholder="secret://SEARCH_TOKEN" className="field-mono" />
          </Field>
        </>
      )}
      <UpstreamField value={upstream} onChange={setUpstream} />
      <UserKeyField value={userKey} onChange={setUserKey} />
    </FormShell>
  );
}
