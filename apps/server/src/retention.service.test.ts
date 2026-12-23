import { afterEach, describe, expect, it, vi } from "vitest";
import { MavioMetrics } from "@mavio/observability";
import { RetentionService } from "./retention.service.js";
import { TraceFailureReporter } from "./trace-failure-reporter.js";

afterEach(() => vi.restoreAllMocks());

function service(sweep: () => Promise<unknown>) {
  const metrics = new MavioMetrics();
  const config = { audit: { retentionDays: 30 }, trace: { retentionDays: 0 } };
  const svc = new RetentionService({} as never, config as never, metrics);
  const spy = vi.fn(sweep);
  (svc as unknown as { repo: unknown }).repo = { sweep: spy };
  return { svc, spy, text: () => metrics.registry.metrics() };
}

describe("RetentionService", () => {
  it("passes the configured days and counts deleted rows", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { svc, spy, text } = service(async () => ({ audit_logs: 3, space_tokens: 0 }));
    await svc.run();
    expect(spy).toHaveBeenCalledWith({ auditDays: 30, traceDays: 0 });
    expect(await text()).toMatch(/retention_deleted_total\{table="audit_logs"\} 3/);
    expect(await text()).toMatch(/retention_runs_total\{outcome="ok"\} 1/);
  });

  it("records skipped and failed runs without throwing", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const skipped = service(async () => null);
    await skipped.svc.run();
    expect(await skipped.text()).toMatch(/retention_runs_total\{outcome="skipped"\} 1/);
    const failed = service(async () => { throw new Error("db down"); });
    await failed.svc.run();
    expect(await failed.text()).toMatch(/retention_runs_total\{outcome="error"\} 1/);
  });
});

it("TraceFailureReporter counts every failure and logs once a minute", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const metrics = new MavioMetrics();
  const reporter = new TraceFailureReporter(metrics);
  for (const t of [0, 1_000, 2_000, 61_000]) reporter.record(new Error("db down"), t);
  expect(warn.mock.calls.map((c) => c[0])).toEqual([
    "[trace] 1 write(s) failed, latest: db down",
    "[trace] 3 write(s) failed, latest: db down",
  ]);
  expect(await metrics.registry.metrics()).toMatch(/trace_write_failures_total 4/);
});
