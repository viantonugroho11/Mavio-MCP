import { Injectable, type OnModuleDestroy } from "@nestjs/common";
import type { SqlTransportDescriptor } from "@mavio/core";
import { dispatchSql, openSqlDriver, type SqlDispatchMeta, type SqlDriver } from "@mavio/import-sql";

@Injectable()
export class SqlDispatcher implements OnModuleDestroy {
  private readonly drivers = new Map<string, Promise<SqlDriver>>();

  private getDriver(serverId: string, descriptor: SqlTransportDescriptor): Promise<SqlDriver> {
    const cached = this.drivers.get(serverId);
    if (cached) return cached;
    const opened = openSqlDriver(descriptor.dialect, descriptor.dsn, { max: 4 });
    // Do not cache a failed open; the next call retries.
    opened.catch(() => this.drivers.delete(serverId));
    this.drivers.set(serverId, opened);
    return opened;
  }

  async dispatch(
    serverId: string,
    descriptor: SqlTransportDescriptor,
    meta: SqlDispatchMeta,
    args: Record<string, unknown>,
  ): Promise<unknown> {
    const driver = await this.getDriver(serverId, descriptor);
    return dispatchSql(driver, meta, args, {
      readOnly: descriptor.readOnly ?? true,
      allowedTables: descriptor.allowedTables,
    });
  }

  invalidate(serverId: string): void {
    const driver = this.drivers.get(serverId);
    if (driver) {
      void driver.then((d) => d.close()).catch(() => undefined);
      this.drivers.delete(serverId);
    }
  }

  async onModuleDestroy(): Promise<void> {
    const all = [...this.drivers.values()];
    this.drivers.clear();
    await Promise.all(all.map((p) => p.then((d) => d.close()).catch(() => undefined)));
  }
}
