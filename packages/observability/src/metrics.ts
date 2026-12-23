import {
  Counter,
  Gauge,
  Histogram,
  Registry,
  collectDefaultMetrics,
} from "prom-client";

export class MavioMetrics {
  readonly registry: Registry;
  readonly routerRequests: Counter<string>;
  readonly routerDuration: Histogram<string>;
  readonly breakerState: Gauge<string>;
  readonly rateLimitDenied: Counter<string>;
  readonly importerRuns: Counter<string>;
  readonly upstreamErrors: Counter<string>;
  readonly upstreamTokenRefresh: Counter<string>;
  readonly upstreamTokenDenied: Counter<string>;
  readonly vaultDecryptFail: Counter<string>;
  readonly eventIngressTotal: Counter<string>;
  readonly eventIngressDuration: Histogram<string>;
  readonly streamReplayTotal: Counter<string>;
  readonly streamReplayGapTotal: Counter<string>;
  readonly resultTruncatedTotal: Counter<string>;
  readonly schemaDriftTotal: Counter<"server" | "tool">;
  readonly metaSearchTotal: Counter;
  readonly metaExecuteSteps: Counter<"mode">;
  readonly spaceInvocations: Counter<"app" | "outcome">;
  readonly traceWriteFailures: Counter;
  readonly retentionDeleted: Counter<"table">;
  readonly retentionRuns: Counter<"outcome">;

  constructor(prefix = "mavio_") {
    this.registry = new Registry();
    collectDefaultMetrics({ register: this.registry, prefix });

    this.routerRequests = new Counter({
      name: `${prefix}router_requests_total`,
      help: "MCP tool calls routed",
      labelNames: ["server", "tool", "outcome"] as const,
      registers: [this.registry],
    });

    this.routerDuration = new Histogram({
      name: `${prefix}router_request_duration_seconds`,
      help: "MCP tool call latency",
      labelNames: ["server", "tool", "outcome"] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.breakerState = new Gauge({
      name: `${prefix}breaker_state`,
      help: "Circuit breaker state (0=closed, 1=half_open, 2=open)",
      labelNames: ["server"] as const,
      registers: [this.registry],
    });

    this.rateLimitDenied = new Counter({
      name: `${prefix}rate_limit_denied_total`,
      help: "Rate-limit denials",
      labelNames: ["server", "scope"] as const,
      registers: [this.registry],
    });

    this.importerRuns = new Counter({
      name: `${prefix}importer_runs_total`,
      help: "Importer executions",
      labelNames: ["kind", "outcome"] as const,
      registers: [this.registry],
    });

    this.upstreamErrors = new Counter({
      name: `${prefix}upstream_errors_total`,
      help: "Errors dispatching to upstream servers",
      labelNames: ["server", "kind"] as const,
      registers: [this.registry],
    });

    this.upstreamTokenRefresh = new Counter({
      name: `${prefix}upstream_token_refresh_total`,
      help: "Per-principal upstream token refresh attempts",
      labelNames: ["provider", "outcome"] as const,
      registers: [this.registry],
    });

    this.upstreamTokenDenied = new Counter({
      name: `${prefix}upstream_token_denied_total`,
      help: "Requests that could not proceed because no valid upstream token was available",
      labelNames: ["provider", "reason"] as const,
      registers: [this.registry],
    });

    this.vaultDecryptFail = new Counter({
      name: `${prefix}vault_decrypt_fail_total`,
      help: "Vault decrypt failures (retired key, tampered ciphertext, corrupt row)",
      labelNames: ["reason"] as const,
      registers: [this.registry],
    });

    this.eventIngressTotal = new Counter({
      name: `${prefix}event_ingress_total`,
      help: "Event Bridge ingress requests (ADR-022)",
      labelNames: ["source", "route", "outcome"] as const,
      registers: [this.registry],
    });

    this.eventIngressDuration = new Histogram({
      name: `${prefix}event_ingress_duration_seconds`,
      help: "Event Bridge ingress dispatch latency",
      labelNames: ["source", "route", "outcome"] as const,
      buckets: [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10],
      registers: [this.registry],
    });

    this.streamReplayTotal = new Counter({
      name: `${prefix}stream_replay_total`,
      help: "SSE stream replays triggered by Last-Event-ID (ADR-024)",
      labelNames: ["session"] as const,
      registers: [this.registry],
    });

    this.streamReplayGapTotal = new Counter({
      name: `${prefix}stream_replay_gap_total`,
      help: "SSE stream replays that encountered a trimmed-event gap (ADR-024)",
      labelNames: ["session"] as const,
      registers: [this.registry],
    });

    this.schemaDriftTotal = new Counter({
      name: `${prefix}schema_drift_total`,
      help: "Successful calls whose response no longer matches the imported output schema (ADR-020)",
      labelNames: ["server", "tool"] as const,
      registers: [this.registry],
    });

    this.metaSearchTotal = new Counter({
      name: `${prefix}meta_search_total`,
      help: "mavio_search_tools calls (ADR-029)",
      registers: [this.registry],
    });

    this.metaExecuteSteps = new Counter({
      name: `${prefix}meta_execute_steps_total`,
      help: "Tool calls made through mavio_execute_tools (ADR-029)",
      labelNames: ["mode"] as const,
      registers: [this.registry],
    });

    // Separate from router_requests_total: an app label there would multiply every server/tool series.
    this.spaceInvocations = new Counter({
      name: `${prefix}space_invocations_total`,
      help: "Tool calls made by Mavio Space apps (ADR-030)",
      labelNames: ["app", "outcome"] as const,
      registers: [this.registry],
    });

    this.traceWriteFailures = new Counter({
      name: `${prefix}trace_write_failures_total`,
      help: "Invocation traces that could not be stored (ADR-020)",
      registers: [this.registry],
    });

    this.retentionDeleted = new Counter({
      name: `${prefix}retention_deleted_total`,
      help: "Rows deleted by the retention job",
      labelNames: ["table"] as const,
      registers: [this.registry],
    });

    this.retentionRuns = new Counter({
      name: `${prefix}retention_runs_total`,
      help: "Retention job runs (skipped = another replica held the lock)",
      labelNames: ["outcome"] as const,
      registers: [this.registry],
    });

    this.resultTruncatedTotal = new Counter({
      name: `${prefix}result_truncated_total`,
      help: "Tool results cut at router.maxResultChars (ADR-029)",
      labelNames: ["server"] as const,
      registers: [this.registry],
    });
  }

  async render(): Promise<string> {
    return this.registry.metrics();
  }

  contentType(): string {
    return this.registry.contentType;
  }
}

export const BREAKER_STATE_VALUE: Record<"closed" | "half_open" | "open", number> = {
  closed: 0,
  half_open: 1,
  open: 2,
};
