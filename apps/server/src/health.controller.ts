import { Controller, Get, Inject, Res } from "@nestjs/common";
import type { Response } from "express";
import { sql, type Kysely } from "kysely";
import type { Redis } from "@mavio/cache";
import type { Database } from "@mavio/registry";
import { REGISTRY_DB } from "./registry.module.js";
import { REDIS } from "./cache.module.js";

const CHECK_TIMEOUT_MS = 2_000;

/** Liveness and readiness for containers, load balancers and `mavio up` (ADR-032). */
@Controller()
export class HealthController {
  constructor(
    @Inject(REGISTRY_DB) private readonly db: Kysely<Database>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  /** The process is up. Never touches dependencies. */
  @Get("healthz")
  healthz(): { status: "ok" } {
    return { status: "ok" };
  }

  /** Ready to serve: Postgres and Redis both answer. */
  @Get("readyz")
  async readyz(@Res() res: Response): Promise<void> {
    const [database, cache] = await Promise.all([
      check(() => sql`SELECT 1`.execute(this.db)),
      check(() => this.redis.ping()),
    ]);
    const ok = database === "ok" && cache === "ok";
    res.status(ok ? 200 : 503).json({ status: ok ? "ok" : "unavailable", checks: { database, cache } });
  }
}

async function check(fn: () => Promise<unknown>): Promise<"ok" | "fail"> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      fn(),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), CHECK_TIMEOUT_MS);
      }),
    ]);
    return "ok";
  } catch {
    return "fail";
  } finally {
    if (timer) clearTimeout(timer);
  }
}
