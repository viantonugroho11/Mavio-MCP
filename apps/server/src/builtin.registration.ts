import { createHash } from "node:crypto";
import { mkdir } from "node:fs/promises";
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { BUILTIN_SERVER_ID, enabledBuiltinTools } from "@mavio/builtin";
import { CapabilityCache, InvalidationBus } from "@mavio/cache";
import type { MavioConfig } from "@mavio/config";
import { NotFoundError } from "@mavio/core";
import { Registry } from "@mavio/registry";
import { CAPABILITY_CACHE, INVALIDATION_BUS } from "./cache.module.js";
import { MAVIO_CONFIG } from "./config.module.js";
import { REGISTRY } from "./registry.module.js";

/**
 * ADR-033: keeps the `mavio-builtin` server in the registry in step with
 * `builtin.*` in YAML, so its tools go through the normal router checks.
 */
@Injectable()
export class BuiltinRegistration implements OnModuleInit {
  constructor(
    @Inject(MAVIO_CONFIG) private readonly config: MavioConfig,
    @Inject(REGISTRY) private readonly registry: Registry,
    @Inject(CAPABILITY_CACHE) private readonly cache: CapabilityCache,
    @Inject(INVALIDATION_BUS) private readonly bus: InvalidationBus,
  ) {}

  async onModuleInit(): Promise<void> {
    const { enabled, tools: toolConfig } = this.config.builtin;
    const tools = enabled ? enabledBuiltinTools(toolConfig) : [];

    if (tools.length === 0) {
      await this.removeIfPresent();
      return;
    }

    for (const fileTool of [toolConfig.file_read, toolConfig.file_write]) {
      if (fileTool?.enabled) await mkdir(fileTool.root, { recursive: true, mode: 0o700 });
    }

    const capabilities = { tools, serverInfo: { name: "mavio-builtin" } };
    const version = createHash("sha256").update(JSON.stringify(tools)).digest("hex").slice(0, 12);
    await this.registry.register({
      id: BUILTIN_SERVER_ID,
      workspaceId: "default",
      projectId: "default",
      name: "Built-in tools",
      sourceType: "builtin",
      transport: { type: "builtin" },
      version,
      metadata: { builtin: true },
      autoApprove: true,
      submittedBy: "system",
    });
    // register() resets approval on conflict; built-in tools are approved by config.
    await this.registry.approve(BUILTIN_SERVER_ID, "system");
    const current = await this.registry.latestCapabilities(BUILTIN_SERVER_ID);
    if (JSON.stringify(current?.tools ?? null) !== JSON.stringify(tools)) {
      await this.registry.snapshotCapabilities(BUILTIN_SERVER_ID, version, capabilities);
    }
    await this.invalidate();
    console.log(`[builtin] ${tools.map((t) => t.name).join(", ")} enabled`);
  }

  private async removeIfPresent(): Promise<void> {
    try {
      await this.registry.get(BUILTIN_SERVER_ID);
    } catch (err) {
      if (err instanceof NotFoundError) return;
      throw err;
    }
    await this.registry.unregister(BUILTIN_SERVER_ID);
    await this.invalidate();
  }

  private async invalidate(): Promise<void> {
    await this.cache.invalidate(BUILTIN_SERVER_ID);
    await this.cache.invalidate();
    await this.bus.publish({ kind: "servers" });
  }
}
