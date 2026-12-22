import { createHash } from "node:crypto";

/**
 * Id of the account every server gets on registration and migration.
 * Must match the SQL backfill in migrations.ts: 'acc_' || substr(md5(server_id), 1, 16).
 */
export function defaultAccountId(serverId: string): string {
  return `acc_${createHash("md5").update(serverId).digest("hex").slice(0, 16)}`;
}
