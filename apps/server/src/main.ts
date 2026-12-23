import "reflect-metadata";
import { bootstrapTracing, shutdownTracing } from "@mavio/observability";
import { NestFactory } from "@nestjs/core";
import type { RbacRepository, SpaceRepository } from "@mavio/registry";
import type { Server as HttpServer } from "node:http";
import { AppModule } from "./app.module.js";
import { RouterService } from "./router.service.js";
import { RBAC_REPO, SPACE_REPO } from "./rbac.module.js";
import { attachWsGateway } from "./ws.gateway.js";
import { corsOrigin, csrfProtection } from "./csrf.middleware.js";
import { authMode, devOpen, listenHost } from "./auth-mode.js";

async function bootstrap(): Promise<void> {
  bootstrapTracing({ serviceName: "mavio-mcp-server", serviceVersion: "0.1.0" });
  const app = await NestFactory.create(AppModule, { bufferLogs: false, rawBody: true });
  // Reflect the request origin AND allow credentials so the web console can
  // read /auth/me and send the mavio_sid session cookie cross-origin.
  app.enableCors({ origin: corsOrigin(), credentials: true });
  app.use(csrfProtection());
  const port = Number(process.env.MAVIO_HTTP_PORT ?? 4000);
  const host = listenHost();
  if (host) await app.listen(port, host);
  else await app.listen(port);
  const httpServer = app.getHttpServer() as HttpServer;
  const router = app.get(RouterService);
  const rbac = app.get<RbacRepository>(RBAC_REPO);
  attachWsGateway(httpServer, router, rbac, app.get<SpaceRepository>(SPACE_REPO));
  console.log(`mavio server listening on http://${host ?? "localhost"}:${port} (auth mode: ${authMode()})`);
  console.log(`  MCP endpoint: POST http://localhost:${port}/mcp`);
  console.log(`  MCP WS:       ws://localhost:${port}/mcp/ws`);
  console.log(`  Admin API:    http://localhost:${port}/api/servers`);
  console.log(`  Metrics:      GET http://localhost:${port}/metrics`);
  if (devOpen()) {
    console.warn("WARNING: MAVIO_DEV_OPEN=1 - requests without a credential have full access. Never use this in production.");
  } else if (authMode() === "multi" && !process.env.MAVIO_ADMIN_API_KEY) {
    console.warn(
      "MAVIO_ADMIN_API_KEY is not set: only sessions, stored API keys and federated identity can sign in. " +
        "Set it to bootstrap access, or MAVIO_DEV_OPEN=1 for local development.",
    );
  }
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.on(sig, () => {
      void shutdownTracing().finally(() => process.exit(0));
    });
  }
}

bootstrap().catch((err) => {
  console.error("bootstrap failed:", err);
  process.exit(1);
});
