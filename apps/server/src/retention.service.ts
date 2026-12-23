import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import type { MavioConfig } from "@mavio/config";
import type { MavioMetrics } from "@mavio/observability";
import { RetentionRepository, type Database } from "@mavio/registry";
import type { Kysely } from "kysely";
import { MAVIO_CONFIG } from "./config.module.js";
import { METRICS } from "./observability.module.js";
import { REGISTRY_DB } from "./registry.module.js";

const FIRST_RUN_MS = 60_000;
const INTERVAL_MS = 60 * 60 * 1000;

/**
 * Deletes old audit rows, traces and expired Space credentials every hour.
 * Set `audit.retentionDays` / `trace.retentionDays` to 0 to keep rows forever.
 */
@Injectable()
export class RetentionService implements OnModuleInit, OnModuleDestroy {
  private readonly repo: Pick<RetentionRepository, "sweep">;
  private readonly timers: NodeJS.Timeout[] = [];

  constructor(
    @Inject(REGISTRY_DB) db: Kysely<Database>,
    @Inject(MAVIO_CONFIG) private readonly config: MavioConfig,
    @Inject(METRICS) private readonly metrics: MavioMetrics,
  ) {
    this.repo = new RetentionRepository(db);
  }

  onModuleInit(): void {
    this.timers.push(
      setTimeout(() => void this.run(), FIRST_RUN_MS).unref(),
      setInterval(() => void this.run(), INTERVAL_MS).unref(),
    );
  }

  onModuleDestroy(): void {
    for (const t of this.timers) clearTimeout(t);
  }

  async run(): Promise<void> {
    try {
      const deleted = await this.repo.sweep({
        auditDays: this.config.audit.retentionDays,
        traceDays: this.config.trace.retentionDays,
      });
      this.metrics.retentionRuns.inc({ outcome: deleted ? "ok" : "skipped" });
      const removed = Object.entries(deleted ?? {}).filter(([, n]) => n > 0);
      for (const [table, n] of removed) this.metrics.retentionDeleted.inc({ table }, n);
      if (removed.length > 0) console.log(`[retention] deleted ${removed.map(([t, n]) => `${t}=${n}`).join(" ")}`);
    } catch (err) {
      this.metrics.retentionRuns.inc({ outcome: "error" });
      console.warn(`[retention] sweep failed: ${(err as Error).message}`);
    }
  }
}
