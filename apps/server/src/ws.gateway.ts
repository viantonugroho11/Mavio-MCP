import type { Server as HttpServer, IncomingMessage } from "node:http";
import type { Socket } from "node:net";
import { WebSocketServer, WebSocket } from "ws";
import type { MCPFrame, Principal } from "@mavio/core";
import type { RbacRepository, SpaceRepository } from "@mavio/registry";
import type { Request } from "express";
import { RouterService } from "./router.service.js";
import { needsNoReply } from "./mcp-rpc.js";
import { resolvePrincipalFromRequest } from "./principal-resolver.js";
import { ambientAccess } from "./auth-mode.js";
import { isTrustedOrigin, trustedOrigins } from "./csrf.middleware.js";

const WS_PATH = "/mcp/ws";

/**
 * Downstream WebSocket transport for MCP clients.
 * Each socket is a single MCP session — client sends JSON-RPC frames, server
 * replies with correlated frames on the same socket. Notifications
 * (capability invalidation) are pushed as `notifications/tools/list_changed`.
 */
export function attachWsGateway(
  httpServer: HttpServer,
  router: RouterService,
  rbac: RbacRepository,
  space?: SpaceRepository,
): WebSocketServer {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on("upgrade", (req: IncomingMessage, socket: Socket, head: Buffer) => {
    if (!req.url || !req.url.startsWith(WS_PATH)) return;
    const onError = (): void => {
      socket.destroy();
    };
    socket.on("error", onError);
    void authenticate(req, rbac, space).then((result) => {
      socket.off("error", onError);
      if (typeof result === "string") {
        socket.end(`HTTP/1.1 ${result}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => {
        wss.emit("connection", ws, req, result);
      });
    });
  });

  wss.on("connection", (ws: WebSocket, _req: IncomingMessage, principal: Principal) => {
    const ping = setInterval(() => {
      if (ws.readyState === ws.OPEN) ws.ping();
    }, 15000);

    ws.on("message", async (raw) => {
      let frame: MCPFrame;
      try {
        frame = JSON.parse(raw.toString()) as MCPFrame;
      } catch {
        return; // ignore malformed
      }
      if (needsNoReply(frame)) return;
      try {
        const response = await router.handle(frame, principal);
        if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(response));
      } catch (err) {
        if (ws.readyState === ws.OPEN) {
          ws.send(
            JSON.stringify({
              jsonrpc: "2.0",
              id: frame.id ?? null,
              error: { code: -32000, message: (err as Error).message },
            }),
          );
        }
      }
    });

    ws.on("close", () => clearInterval(ping));
    ws.on("error", () => clearInterval(ping));
  });

  return wss;
}

/** The caller's principal, or the HTTP status line to refuse the upgrade with. */
async function authenticate(
  req: IncomingMessage,
  rbac: RbacRepository,
  space?: SpaceRepository,
): Promise<Principal | string> {
  // Browsers may open a WebSocket to any host, so check Origin when a request
  // with no credential would be let in.
  const origin = req.headers.origin;
  if (origin && ambientAccess() && !req.headers.authorization) {
    const configured = (process.env.MAVIO_TRUSTED_ORIGINS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (!isTrustedOrigin(origin, trustedOrigins(configured))) return "403 Forbidden";
  }
  const principal = await resolvePrincipalFromRequest(reqShim(req), rbac, { strict: true, space }).catch(
    () => undefined,
  );
  return principal ?? "401 Unauthorized";
}

function reqShim(req: IncomingMessage): Request {
  const headers = req.headers;
  return {
    headers,
    header: (name: string) => {
      const v = headers[name.toLowerCase()];
      return Array.isArray(v) ? v[0] : v;
    },
  } as unknown as Request;
}
