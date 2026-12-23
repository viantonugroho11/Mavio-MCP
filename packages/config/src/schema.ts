import { z } from "zod";

const StdioTransport = z.object({
  type: z.literal("stdio"),
  command: z.string(),
  args: z.array(z.string()).optional(),
  env: z.record(z.string(), z.string()).optional(),
  cwd: z.string().optional(),
  mode: z.enum(["per-session", "shared"]).optional(),
});

const HttpTransport = z.object({
  type: z.literal("http"),
  baseUrl: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
  auth: z
    .union([
      z.object({ type: z.literal("bearer"), secretRef: z.string() }),
      z.object({ type: z.literal("none") }),
    ])
    .optional(),
});

const SqlTransport = z.object({
  type: z.literal("sql"),
  dialect: z.enum(["postgres", "mysql", "sqlite"]),
  dsn: z.string(),
  allowedTables: z.array(z.string()).optional(),
  readOnly: z.boolean().default(true),
});

const MongoTransport = z.object({
  type: z.literal("mongodb"),
  uri: z.string(),
  database: z.string().optional(),
  allowedCollections: z.array(z.string()).optional(),
});

const RedisTransport = z.object({
  type: z.literal("redis"),
  url: z.string(),
});

const KafkaTransport = z.object({
  type: z.literal("kafka"),
  brokers: z.array(z.string()).min(1),
  allowedTopics: z.array(z.string()).optional(),
});

const GraphqlTransport = z.object({
  type: z.literal("graphql"),
  endpoint: z.string().url(),
  headers: z.record(z.string(), z.string()).optional(),
  auth: z
    .union([
      z.object({ type: z.literal("bearer"), secretRef: z.string() }),
      z.object({ type: z.literal("none") }),
    ])
    .optional(),
});

const Transport = z.discriminatedUnion("type", [
  StdioTransport,
  HttpTransport,
  SqlTransport,
  GraphqlTransport,
  MongoTransport,
  RedisTransport,
  KafkaTransport,
]);

const OpenApiSource = z.object({
  type: z.literal("openapi"),
  url: z.string().url().optional(),
  path: z.string().optional(),
});

const SqlSource = z.object({
  type: z.literal("sql"),
  dsn: z.string(),
  allowedTables: z.array(z.string()).optional(),
});

const GraphqlSource = z.object({
  type: z.literal("graphql"),
  endpoint: z.string().url(),
});

const McpSource = z.object({
  type: z.literal("mcp"),
});

const Source = z.discriminatedUnion("type", [OpenApiSource, SqlSource, GraphqlSource, McpSource]);

const ServerConfig = z.object({
  id: z.string().min(1),
  workspace: z.string().min(1),
  project: z.string().min(1),
  name: z.string().optional(),
  source: Source.optional(),
  transport: Transport,
  tags: z.array(z.string()).optional(),
});

const ApiKeyProvider = z.object({
  type: z.literal("apiKey"),
  id: z.string(),
});

const AuthProvider = z.discriminatedUnion("type", [ApiKeyProvider]);

/** A whole domain name: lower-case labels, no `@`, no wildcards. */
const Domain = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(
    z
      .string()
      .regex(
        /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/,
        "must be a plain domain such as acme.com (no @, no wildcards)",
      ),
  );

const Email = z
  .string()
  .transform((s) => s.trim().toLowerCase())
  .pipe(z.string().email());

/** ADR-031 admission policy for one OIDC provider. */
const OidcPolicy = z.object({
  allowedDomains: z.array(Domain).default([]),
  requireHostedDomain: z.boolean().default(false),
  requireVerifiedEmail: z.boolean().default(true),
  defaultRole: z.string().min(1).optional(),
  hdHint: Domain.optional(),
});

const OidcProviderConfig = z
  .object({
    id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
    displayName: z.string().optional(),
    issuer: z.string().url(),
    clientId: z.string().min(1),
    clientSecretRef: z.string().min(1),
    redirectUri: z.string().url(),
    scopes: z.array(z.string()).default(["openid", "profile", "email"]),
    enabled: z.boolean().default(true),
    policy: OidcPolicy.prefault({}),
  })
  .refine((p) => !p.policy.requireHostedDomain || p.policy.allowedDomains.length > 0, {
    message: "policy.requireHostedDomain needs at least one entry in policy.allowedDomains",
    path: ["policy", "allowedDomains"],
  });

const OidcAdmin = z.object({ email: Email, role: z.string().min(1) });

const OidcConfig = z
  .object({
    providers: z.array(OidcProviderConfig).default([]),
    /** Email -> role. YAML only; never settable from the DB or API. */
    admins: z.array(OidcAdmin).default([]),
    allowPolicyOverride: z.boolean().default(false),
    maxDefaultRole: z.string().default("viewer"),
  })
  .superRefine((cfg, ctx) => {
    const ids = new Set<string>();
    cfg.providers.forEach((p, i) => {
      if (ids.has(p.id)) ctx.addIssue({ code: "custom", message: `duplicate provider id ${p.id}`, path: ["providers", i, "id"] });
      ids.add(p.id);
    });
    const emails = new Set<string>();
    cfg.admins.forEach((a, i) => {
      if (emails.has(a.email)) ctx.addIssue({ code: "custom", message: `duplicate admin ${a.email}`, path: ["admins", i, "email"] });
      emails.add(a.email);
    });
  });

const BuiltinFiles = z.object({
  enabled: z.boolean().default(false),
  root: z.string().min(1).default("/data/mavio-files"),
  maxBytes: z.number().int().positive().default(1_048_576),
});

/** One folder per site (jot or space), each with its own root. */
const BuiltinSite = (defaultRoot: string) =>
  z.object({
    enabled: z.boolean().default(false),
    root: z.string().min(1).default(defaultRoot),
    maxBytes: z.number().int().positive().default(5_242_880),
  });

/** ADR-033: tools served by the in-process `mavio-builtin` server. Every tool is off until enabled. */
const BuiltinConfig = z.object({
  enabled: z.boolean().default(false),
  tools: z
    .object({
      http_fetch: z
        .object({
          enabled: z.boolean().default(false),
          allowHosts: z.array(z.string().min(1)).default([]),
          maxBytes: z.number().int().positive().default(1_048_576),
          timeoutMs: z.number().int().positive().default(10_000),
        })
        .refine((t) => !t.enabled || t.allowHosts.length > 0, {
          message: "http_fetch needs at least one entry in allowHosts",
        })
        .optional(),
      file_read: BuiltinFiles.optional(),
      file_write: BuiltinFiles.optional(),
      time: z.object({ enabled: z.boolean().default(false) }).optional(),
      /** files_list, files_stat, files_read, files_write, files_delete share one folder root. */
      files: BuiltinFiles.optional(),
      jots: BuiltinSite("/data/mavio-jots").optional(),
      spaces: BuiltinSite("/data/mavio-spaces").optional(),
      /** Fetch-only browser: allowHosts is required when enabled, JavaScript is not run. */
      browser: z
        .object({
          enabled: z.boolean().default(false),
          allowHosts: z.array(z.string().min(1)).default([]),
          maxBytes: z.number().int().positive().default(1_048_576),
          timeoutMs: z.number().int().positive().default(10_000),
        })
        .refine((t) => !t.enabled || t.allowHosts.length > 0, {
          message: "browser needs at least one entry in allowHosts",
        })
        .optional(),
    })
    .prefault({}),
});

/** Days to keep rows; 0 keeps them forever. */
const RetentionDays = (days: number) => z.number().int().min(0).default(days);

const ToolSurface = z.enum(["flat", "meta", "auto"]);

export const MavioConfigSchema = z.object({
  version: z.literal(1),
  mavio: z.object({
    publicUrl: z.string().url().optional(),
    dataDir: z.string().default("./.mavio"),
  }),
  database: z.object({ url: z.string() }),
  cache: z.object({ url: z.string() }),
  auth: z.object({
    providers: z.array(AuthProvider).default([{ type: "apiKey", id: "default" }]),
    oidc: OidcConfig.prefault({}),
  }),
  workspaces: z
    .array(
      z.object({
        id: z.string().min(1),
        name: z.string(),
        projects: z
          .array(z.object({ id: z.string().min(1), name: z.string() }))
          .default([]),
      }),
    )
    .default([]),
  servers: z.array(ServerConfig).default([]),
  router: z
    .object({
      endpoint: z.string().default("/mcp"),
      maxResultChars: z.number().int().positive().default(60_000),
      /**
       * What `tools/list` returns (ADR-029): every tool, the four `mavio_*`
       * meta-tools, or meta-tools only for callers who can use more than
       * `metaThreshold` tools.
       */
      toolSurface: ToolSurface.default("flat"),
      metaThreshold: z.number().int().positive().default(64),
      /** Overrides `toolSurface` for single principals, by principal id. */
      toolSurfaceByPrincipal: z.record(z.string(), ToolSurface).optional(),
      rateLimit: z
        .object({ rpm: z.number(), burst: z.number() })
        .optional(),
      circuitBreaker: z
        .object({
          failureThreshold: z.number().int().positive().default(5),
          resetMs: z.number().int().positive().default(30_000),
          halfOpenMaxCalls: z.number().int().positive().default(1),
        })
        .optional(),
      /** Processes of stdio servers, kept running between calls (ADR-026). */
      stdio: z
        .object({
          idleMs: z.number().int().positive().default(300_000),
          maxProcesses: z.number().int().positive().default(32),
          callTimeoutMs: z.number().int().positive().default(300_000),
        })
        .prefault({}),
    })
    .prefault({ endpoint: "/mcp" }),
  builtin: BuiltinConfig.prefault({}),
  /** Settings handed to a plugin when it starts, by package name (ADR-008). */
  plugins: z.object({ config: z.record(z.string(), z.record(z.string(), z.unknown())).default({}) }).prefault({}),
  /** Brokers that event routes can read from (ADR-022). */
  events: z
    .object({
      /** Start of the Kafka group and NATS consumer names. Give each Mavio installation on one broker its own. */
      consumerPrefix: z.string().regex(/^[A-Za-z0-9_-]+$/).default("mavio"),
      kafka: z
        .object({
          brokers: z.array(z.string().min(1)).min(1),
          ssl: z.boolean().optional(),
          sasl: z
            .object({
              mechanism: z.enum(["plain", "scram-sha-256", "scram-sha-512"]),
              username: z.string(),
              password: z.string(),
            })
            .optional(),
        })
        .optional(),
      nats: z
        .object({
          servers: z.array(z.string().min(1)).min(1),
          token: z.string().optional(),
          user: z.string().optional(),
          pass: z.string().optional(),
          credsFile: z.string().optional(),
          tls: z.boolean().optional(),
          /** False reads plain subjects, where messages can be lost. */
          jetstream: z.boolean().default(true),
        })
        .optional(),
    })
    .prefault({}),
  /** ADR-016: the compliance record. */
  audit: z.object({ retentionDays: RetentionDays(90) }).prefault({}),
  /** ADR-020: debugging data. */
  trace: z.object({ retentionDays: RetentionDays(7) }).prefault({}),
});

export type ToolSurfaceMode = z.infer<typeof ToolSurface>;
export type MavioConfig = z.infer<typeof MavioConfigSchema>;
export type ServerConfigEntry = z.infer<typeof ServerConfig>;
export type OidcConfigEntry = z.infer<typeof OidcConfig>;
export type OidcProviderConfigEntry = z.infer<typeof OidcProviderConfig>;
export type OidcPolicyEntry = z.infer<typeof OidcPolicy>;
export type BuiltinConfigEntry = z.infer<typeof BuiltinConfig>;
export type OidcAdminEntry = z.infer<typeof OidcAdmin>;
