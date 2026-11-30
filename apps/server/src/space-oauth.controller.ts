import { Body, Controller, Get, Inject, Post, Query, Req, Res } from "@nestjs/common";
import type { Request, Response } from "express";
import { parse as parseCookie } from "cookie";
import { SpaceRepository } from "@mavio/registry";
import { SPACE_REPO } from "./rbac.module.js";
import { SESSION_STORE } from "./session.module.js";
import { SessionStore } from "./session.store.js";
import { authMode, singleUserPrincipal } from "./auth-mode.js";
import {
  OAuthError,
  SpaceOAuthService,
  clientCredentialsFrom,
  spaceOAuthConfigFromEnv,
  type AuthorizeRequest,
  type ConsentUser,
} from "./space-oauth.js";

const COOKIE_NAME = "mavio_sid";

/** Web console origin hosting the consent page (ADR-030 item 7). */
export function webConsoleUrl(env: NodeJS.ProcessEnv = process.env): string {
  return (env.MAVIO_WEB_URL ?? "http://localhost:3000").replace(/\/+$/, "");
}

/** Browser navigation to /authorize goes to the consent page; API clients get JSON. */
export function consentRedirectUrl(originalUrl: string, env: NodeJS.ProcessEnv = process.env): string {
  const q = originalUrl.includes("?") ? originalUrl.slice(originalUrl.indexOf("?")) : "";
  return `${webConsoleUrl(env)}/space/consent${q}`;
}

export function spaceEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.MAVIO_SPACE_ENABLED === "true";
}

/**
 * ADR-030 item 3. Consent needs a browser session (cookie), never a bearer
 * token: an API key or Space token must not be able to grant an app access.
 * The consent UI (item 7) reads GET /authorize and posts the decision back.
 */
@Controller("space/oauth")
export class SpaceOAuthController {
  private readonly oauth: SpaceOAuthService;

  constructor(
    @Inject(SPACE_REPO) repo: SpaceRepository,
    @Inject(SESSION_STORE) private readonly sessions: SessionStore,
  ) {
    this.oauth = new SpaceOAuthService(repo, spaceOAuthConfigFromEnv());
  }

  @Get("authorize")
  async describe(@Query() q: AuthorizeRequest, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!this.guardEnabled(res)) return;
    if (req.accepts(["json", "html"]) === "html") {
      res.redirect(302, consentRedirectUrl(req.originalUrl));
      return;
    }
    const user = await this.sessionUser(req);
    if (!user) {
      res.status(401).json({ error: "login_required", error_description: "log in to Mavio to review this app" });
      return;
    }
    await this.handle(res, async () => {
      const v = await this.oauth.validateAuthorize(q, user);
      if ("redirectError" in v) return res.json({ redirect: v.redirectError });
      return res.json({
        app: { id: v.app.id, name: v.app.name, type: v.app.type },
        scopes: v.scopes,
        redirect_uri: v.redirectUri,
        state: q.state,
      });
    });
  }

  @Post("authorize")
  async decide(
    @Body() body: AuthorizeRequest & { decision?: string },
    @Req() req: Request,
    @Res() res: Response,
  ): Promise<void> {
    if (!this.guardEnabled(res)) return;
    const user = await this.sessionUser(req);
    if (!user) {
      res.status(401).json({ error: "login_required", error_description: "log in to Mavio to review this app" });
      return;
    }
    await this.handle(res, async () => {
      const redirect =
        body.decision === "approve" ? await this.oauth.approve(body, user) : await this.oauth.deny(body, user);
      return res.json({ redirect });
    });
  }

  @Post("token")
  async token(@Body() body: Record<string, string | undefined>, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!this.guardEnabled(res)) return;
    res.setHeader("cache-control", "no-store");
    res.setHeader("pragma", "no-cache");
    await this.handle(res, async () => {
      const creds = clientCredentialsFrom(req.header("authorization"), body);
      return res.json(await this.oauth.token(body, creds));
    });
  }

  @Post("revoke")
  async revoke(@Body() body: Record<string, string | undefined>, @Req() req: Request, @Res() res: Response): Promise<void> {
    if (!this.guardEnabled(res)) return;
    await this.handle(res, async () => {
      await this.oauth.revoke(body.token, clientCredentialsFrom(req.header("authorization"), body));
      return res.status(200).json({});
    });
  }

  private guardEnabled(res: Response): boolean {
    if (spaceEnabled()) return true;
    res.status(404).json({ error: "not_found", error_description: "Mavio Space is disabled" });
    return false;
  }

  private async sessionUser(req: Request): Promise<ConsentUser | null> {
    if (authMode() === "single") {
      const owner = singleUserPrincipal();
      return { id: owner.id, workspaceId: owner.workspaceId };
    }
    const sid = req.headers.cookie ? parseCookie(req.headers.cookie)[COOKIE_NAME] : undefined;
    if (!sid) return null;
    const session = await this.sessions.read(sid);
    return session ? { id: session.principalId, workspaceId: session.workspaceId } : null;
  }

  private async handle(res: Response, fn: () => Promise<unknown>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      if (err instanceof OAuthError) {
        if (err.status === 401) res.setHeader("www-authenticate", 'Basic realm="mavio-space"');
        res.status(err.status).json({ error: err.code, error_description: err.message });
        return;
      }
      throw err;
    }
  }
}
