import { Controller, Delete, Get, Headers, Req, Res, UseGuards } from "@nestjs/common";
import type { Request, Response } from "express";
import { StreamableHttpSessionRegistry } from "./streamable-http.session-registry.js";
import { McpAuthGuard } from "./mcp-auth.guard.js";

@Controller("mcp")
@UseGuards(McpAuthGuard)
export class StreamableHttpController {
  constructor(private readonly registry: StreamableHttpSessionRegistry) {}

  @Get()
  async stream(
    @Req() req: Request,
    @Res() res: Response,
    @Headers("mcp-session-id") sessionId: string | undefined,
    @Headers("last-event-id") lastEventId: string | undefined,
  ): Promise<void> {
    if (!sessionId || !(await this.registry.has(sessionId))) {
      res.status(404).end();
      return;
    }
    res.setHeader("content-type", "text/event-stream");
    res.setHeader("cache-control", "no-cache, no-transform");
    res.setHeader("connection", "keep-alive");
    res.flushHeaders?.();

    this.registry.touch(sessionId);
    await this.registry.attachPushStream(sessionId, res, lastEventId);

    const ping = setInterval(() => {
      try {
        res.write(`: keep-alive\n\n`);
      } catch {
        /* stream closed */
      }
    }, 15000);

    req.on("close", () => {
      clearInterval(ping);
      this.registry.detachPushStream(sessionId);
    });
  }

  @Delete()
  async terminate(
    @Res() res: Response,
    @Headers("mcp-session-id") sessionId: string | undefined,
  ): Promise<void> {
    if (!sessionId || !(await this.registry.has(sessionId))) {
      res.status(404).end();
      return;
    }
    this.registry.delete(sessionId);
    res.status(200).end();
  }
}
