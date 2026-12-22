import type { Kysely } from "kysely";
import { NotFoundError } from "@mavio/core";
import type { Database } from "./schema.js";
import { defaultAccountId } from "./account-ids.js";

export interface ServerAccount {
  id: string;
  serverId: string;
  label: string;
  isDefault: boolean;
  enabled: boolean;
  transportOverrides: Record<string, unknown>;
}

export class ServerAccountRepository {
  constructor(private readonly db: Kysely<Database>) {}

  /** Create the default account for a server if missing. Idempotent. */
  async ensureDefault(serverId: string): Promise<void> {
    await this.db
      .insertInto("server_accounts")
      .values({
        id: defaultAccountId(serverId),
        server_id: serverId,
        label: "default",
        is_default: true,
        enabled: true,
        transport_overrides: JSON.stringify({}),
      })
      .onConflict((oc) => oc.doNothing())
      .execute();
  }

  async list(serverId: string): Promise<ServerAccount[]> {
    const rows = await this.db
      .selectFrom("server_accounts")
      .selectAll()
      .where("server_id", "=", serverId)
      .orderBy("label", "asc")
      .execute();
    return rows.map(toAccount);
  }

  /**
   * Account for a dispatch. `accountId` undefined resolves the default account.
   * Throws NotFoundError when the id is not an account of this server.
   */
  async resolve(serverId: string, accountId?: string): Promise<ServerAccount> {
    const id = accountId ?? defaultAccountId(serverId);
    const row = await this.db
      .selectFrom("server_accounts")
      .selectAll()
      .where("id", "=", id)
      .where("server_id", "=", serverId)
      .executeTakeFirst();
    if (!row) throw new NotFoundError(`account ${id} on server ${serverId}`);
    return toAccount(row);
  }
}

function toAccount(row: {
  id: string;
  server_id: string;
  label: string;
  is_default: boolean;
  enabled: boolean;
  transport_overrides: unknown;
}): ServerAccount {
  return {
    id: row.id,
    serverId: row.server_id,
    label: row.label,
    isDefault: row.is_default,
    enabled: row.enabled,
    transportOverrides: (row.transport_overrides ?? {}) as Record<string, unknown>,
  };
}
