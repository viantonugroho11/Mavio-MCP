/**
 * ADR-030 Mavio Space: an app acting on behalf of a user. Its effective
 * permission is the user's RBAC decision AND the scopes the user granted the
 * app AND the side-effect ceiling AND the app being active. This module holds
 * the grant-side half; RBAC stays in the engine.
 */

export type SpaceEffect = "read" | "write" | "destructive";

const EFFECT_RANK: Record<SpaceEffect, number> = { read: 0, write: 1, destructive: 2 };

/** Space context the auth layer attaches to `Principal.attributes.space`. */
export interface SpaceContext {
  appId: string;
  grantId: string | null;
  scopes: string[];
  maxEffect: SpaceEffect;
  appActive: boolean;
}

export interface SpaceDecision {
  allowed: boolean;
  reason: string;
}

const SCOPE_RE = /^(tools:read|server:[^\s:]+|tool:[^\s:]+\.[^\s]+|effect:(read|write|destructive))$/;

export function isValidSpaceScope(scope: string): boolean {
  return SCOPE_RE.test(scope);
}

/** Highest effect named by `effect:*` scopes; `fallback` when none is present. */
export function maxEffectFromScopes(scopes: string[], fallback: SpaceEffect = "read"): SpaceEffect {
  let best: SpaceEffect | undefined;
  for (const s of scopes) {
    if (!s.startsWith("effect:")) continue;
    const e = s.slice("effect:".length) as SpaceEffect;
    if (!(e in EFFECT_RANK)) continue;
    if (!best || EFFECT_RANK[e] > EFFECT_RANK[best]) best = e;
  }
  return best ?? fallback;
}

export function effectWithin(effect: SpaceEffect, max: SpaceEffect): boolean {
  return EFFECT_RANK[effect] <= EFFECT_RANK[max];
}

/** Does the grant cover invoking `serverId.toolName`? Ignores effect. */
export function spaceScopeAllows(ctx: SpaceContext, serverId: string, toolName: string): SpaceDecision {
  if (!ctx.appActive) return { allowed: false, reason: `space app ${ctx.appId} is not active` };
  if (ctx.scopes.includes(`server:${serverId}`)) return { allowed: true, reason: "server scope" };
  if (ctx.scopes.includes(`tool:${serverId}.${toolName}`)) return { allowed: true, reason: "tool scope" };
  return { allowed: false, reason: `space grant lacks scope for ${serverId}.${toolName}` };
}

/** Is the tool's side-effect label under the grant's ceiling? */
export function spaceEffectAllows(ctx: SpaceContext, effect: SpaceEffect): SpaceDecision {
  if (effectWithin(effect, ctx.maxEffect)) return { allowed: true, reason: "effect within grant" };
  return { allowed: false, reason: `tool effect ${effect} exceeds space grant max ${ctx.maxEffect}` };
}

export function spaceContextOf(attributes: Record<string, unknown> | undefined): SpaceContext | undefined {
  const s = attributes?.["space"] as SpaceContext | undefined;
  return s && typeof s.appId === "string" ? s : undefined;
}
