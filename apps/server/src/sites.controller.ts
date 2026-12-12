import { Controller, Get, Inject, Req, Res } from "@nestjs/common";
import { stat } from "node:fs/promises";
import type { Request, Response } from "express";
import type { MavioConfig } from "@mavio/config";
import { resolveInsideRoot } from "@mavio/builtin";
import { MAVIO_CONFIG } from "./config.module.js";

const SITE_NAME = /^[a-z0-9](?:[a-z0-9-]{0,62}[a-z0-9])?$/;

/**
 * Public static hosting for jots (/j/<name>/) and spaces (/s/<name>/).
 * Served only when the matching builtin tool block is enabled in config.
 * Files are read from the site folder under its configured root; no auth is applied.
 */
@Controller()
export class SitesController {
  constructor(@Inject(MAVIO_CONFIG) private readonly config: MavioConfig) {}

  @Get("j/:name")
  jotRoot(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.serve("jots", String(req.params.name), "", req, res);
  }

  @Get("j/:name/*rest")
  jotFile(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.serve("jots", String(req.params.name), wildcardPath(req.params["rest"]), req, res);
  }

  @Get("s/:name")
  spaceRoot(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.serve("spaces", String(req.params.name), "", req, res);
  }

  @Get("s/:name/*rest")
  spaceFile(@Req() req: Request, @Res() res: Response): Promise<void> {
    return this.serve("spaces", String(req.params.name), wildcardPath(req.params["rest"]), req, res);
  }

  private async serve(
    kind: "jots" | "spaces",
    name: string,
    rest: string,
    req: Request,
    res: Response,
  ): Promise<void> {
    const cfg = this.config.builtin.tools[kind];
    if (!this.config.builtin.enabled || !cfg?.enabled || !SITE_NAME.test(name)) {
      res.status(404).type("text/plain").send("not found");
      return;
    }
    // Bare /j/<name> must end in a slash so relative links in the site resolve.
    if (rest === "" && !req.path.endsWith("/")) {
      res.redirect(301, `${req.path}/`);
      return;
    }

    let relative = `${name}/${rest}`;
    try {
      let full = await resolveInsideRoot(cfg.root, relative);
      const info = await stat(full);
      if (info.isDirectory()) {
        relative = `${relative.replace(/\/$/, "")}/index.html`;
        full = await resolveInsideRoot(cfg.root, relative);
      }
      await new Promise<void>((resolve, reject) => {
        res.setHeader("X-Content-Type-Options", "nosniff");
        res.sendFile(full, { dotfiles: "deny" }, (err) => (err ? reject(err) : resolve()));
      });
    } catch {
      if (!res.headersSent) res.status(404).type("text/plain").send("not found");
    }
  }
}

/** Express 5 returns a wildcard capture as an array of path segments. */
function wildcardPath(v: string | string[] | undefined): string {
  return Array.isArray(v) ? v.join("/") : (v ?? "");
}
