import { sql, type Kysely } from "kysely";
import type { Database } from "./schema.js";

/** Arbitrary constant: the Postgres advisory lock key for the retention job. */
const RETENTION_LOCK_KEY = 7_420_351_119;

/** Days to keep rows. 0 keeps them forever. */
export interface RetentionPolicy {
  auditDays: number;
  traceDays: number;
}

export type RetentionResult = Record<string, number>;

/**
 * Expired credentials stay a day longer, so a client that presents one late
 * still triggers reuse detection.
 */
const EXPIRED_CREDENTIAL_GRACE_DAYS = 1;

export class RetentionRepository {
  constructor(
    private readonly db: Kysely<Database>,
    private readonly batchSize = 5_000,
  ) {}

  /**
   * Deletes rows past their retention and returns the count per table. Returns
   * null when another replica is already sweeping.
   */
  async sweep(policy: RetentionPolicy): Promise<RetentionResult | null> {
    return this.db.connection().execute(async (conn) => {
      const lock = await sql<{ ok: boolean }>`SELECT pg_try_advisory_lock(${RETENTION_LOCK_KEY}) AS ok`.execute(conn);
      if (!lock.rows[0]?.ok) return null;
      try {
        const deleted: RetentionResult = {};
        if (policy.traceDays > 0) {
          deleted.invocation_traces = await this.purge(conn, "invocation_traces", "timestamp", policy.traceDays);
        }
        if (policy.auditDays > 0) {
          deleted.audit_logs = await this.purge(conn, "audit_logs", "at", policy.auditDays);
        }
        for (const table of ["space_auth_codes", "space_tokens", "space_refresh_tokens"]) {
          deleted[table] = await this.purge(conn, table, "expires_at", EXPIRED_CREDENTIAL_GRACE_DAYS);
        }
        return deleted;
      } finally {
        await sql`SELECT pg_advisory_unlock(${RETENTION_LOCK_KEY})`.execute(conn);
      }
    });
  }

  /** Deletes in batches, each its own statement, so no lock is held for long. */
  private async purge(conn: Kysely<Database>, table: string, column: string, days: number): Promise<number> {
    let total = 0;
    for (;;) {
      const res = await sql`
        DELETE FROM ${sql.table(table)} WHERE id IN (
          SELECT id FROM ${sql.table(table)}
          WHERE ${sql.ref(column)} < now() - make_interval(days => ${days}::int)
          LIMIT ${this.batchSize}
        )`.execute(conn);
      const n = Number(res.numAffectedRows ?? 0n);
      total += n;
      if (n < this.batchSize) return total;
    }
  }
}
