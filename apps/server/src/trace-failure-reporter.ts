import type { MavioMetrics } from "@mavio/observability";

const LOG_EVERY_MS = 60_000;

/**
 * Trace writes never fail the tool call, but losing them silently hides a
 * broken database. Counts every failure and logs at most once a minute.
 */
export class TraceFailureReporter {
  private lastLogAt = Number.NEGATIVE_INFINITY;
  private unlogged = 0;

  constructor(private readonly metrics: Pick<MavioMetrics, "traceWriteFailures">) {}

  record(err: unknown, now = Date.now()): void {
    this.metrics.traceWriteFailures.inc();
    this.unlogged += 1;
    if (now - this.lastLogAt < LOG_EVERY_MS) return;
    console.warn(`[trace] ${this.unlogged} write(s) failed, latest: ${err instanceof Error ? err.message : String(err)}`);
    this.lastLogAt = now;
    this.unlogged = 0;
  }
}
