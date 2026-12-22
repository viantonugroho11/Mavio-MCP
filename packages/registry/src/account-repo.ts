import type { Kysely } from "kysely";
import { sql } from "kysely";
import { randomBytes } from "node:crypto";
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

export interface AccountPatch {
  label?: string;
  enabled?: boolean;
  isDefault?: boolean;
  transportOverrides?: Record<string, unknown>;
}

/** Rejected state change, e.g. disabling or deleting the default account. */
export class AccountStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AccountStateError";
  }
}

/** Unique violation on (server_id, label). */
export class AccountLabelConflictError extends Error {
  constructor(label: string) {
    super(`account label already exists: ${label}`);
    this.name = "AccountLabelConflictError";
  }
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

  async create(
    serverId: string,
    input: { label: string; transportOverrides: Record<string, unknown> },
  ): Promise<ServerAccount> {
    const id = newAccountId();
    try {
      const row = await this.db
        .insertInto("server_accounts")
        .values({
          id,
          server_id: serverId,
          label: input.label,
          is_default: false,
          enabled: true,
          transport_overrides: JSON.stringify(input.transportOverrides),
        })
        .returningAll()
        .executeTakeFirstOrThrow();
      return toAccount(row);
    } catch (err) {
      if (isUniqueViolation(err)) throw new AccountLabelConflictError(input.label);
      throw err;
    }
  }

  async update(serverId: string, accountId: string, patch: AccountPatch): Promise<ServerAccount> {
    try {
      return await this.db.transaction().execute(async (trx) => {
        const current = await trx
          .selectFrom("server_accounts")
          .selectAll()
          .where("id", "=", accountId)
          .where("server_id", "=", serverId)
          .forUpdate()
          .executeTakeFirst();
        if (!current) throw new NotFoundError(`account ${accountId} on server ${serverId}`);

        if (patch.enabled === false && current.is_default) {
          throw new AccountStateError("default account cannot be disabled; set another account as default first");
        }
        if (patch.isDefault === false && current.is_default) {
          throw new AccountStateError("set another account as default instead of unsetting this one");
        }
        // Clear the old default before setting the new one (partial unique index).
        if (patch.isDefault === true && !current.is_default) {
          await trx
            .updateTable("server_accounts")
            .set({ is_default: false })
            .where("server_id", "=", serverId)
            .where("id", "!=", accountId)
            .execute();
        }

        const changes: Record<string, unknown> = { updated_at: sql`now()` };
        if (patch.label !== undefined) changes.label = patch.label;
        if (patch.enabled !== undefined) changes.enabled = patch.enabled;
        if (patch.isDefault !== undefined) changes.is_default = patch.isDefault;
        if (patch.transportOverrides !== undefined) {
          changes.transport_overrides = JSON.stringify(patch.transportOverrides);
        }

        const row = await trx
          .updateTable("server_accounts")
          .set(changes)
          .where("id", "=", accountId)
          .returningAll()
          .executeTakeFirstOrThrow();
        return toAccount(row);
      });
    } catch (err) {
      if (isUniqueViolation(err) && patch.label !== undefined) {
        throw new AccountLabelConflictError(patch.label);
      }
      throw err;
    }
  }

  /**
   * Delete a non-default account and every credential stored under it, in one
   * transaction. Credentials are keyed `user-key:<accountId>` (see
   * upstream-auth.module.ts userCredentialProviderId).
   */
  async remove(serverId: string, accountId: string): Promise<void> {
    await this.db.transaction().execute(async (trx) => {
      const current = await trx
        .selectFrom("server_accounts")
        .select(["id", "is_default"])
        .where("id", "=", accountId)
        .where("server_id", "=", serverId)
        .executeTakeFirst();
      if (!current) throw new NotFoundError(`account ${accountId} on server ${serverId}`);
      if (current.is_default) {
        throw new AccountStateError("default account cannot be deleted; set another account as default first");
      }
      await trx.deleteFrom("principal_upstream_credentials").where("provider_id", "=", `user-key:${accountId}`).execute();
      await trx.deleteFrom("server_accounts").where("id", "=", accountId).execute();
    });
  }
}

/** 16 hex chars from 8 random bytes. Dot- and @-free, matches the table check. */
function newAccountId(): string {
  return `acc_${randomBytes(8).toString("hex")}`;
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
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
