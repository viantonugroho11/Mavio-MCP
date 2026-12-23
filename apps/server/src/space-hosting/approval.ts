/**
 * ADR-034 approval rules for hosted Space tool calls. Pure: the caller supplies
 * the stored mode (if any) and the tool's effect; nothing here reads the page.
 *
 * - read tools never ask and have no setting;
 * - write tools default to `auto` (Always allow);
 * - destructive and unlabelled tools default to `ask` (Ask first).
 *
 * A stored `ask` on a write tool asks; a stored `auto` on a destructive tool
 * runs without asking only because a person set it in the portal.
 */

export type ToolEffect = "read" | "write" | "destructive";
export type ApprovalMode = "auto" | "ask";

export function normalizeEffect(effect: string | undefined): ToolEffect {
  if (effect === "read" || effect === "write") return effect;
  // Unlabelled or unknown effects are treated as destructive (ADR-021).
  return "destructive";
}

export function defaultMode(effect: ToolEffect): ApprovalMode {
  return effect === "write" ? "auto" : "ask";
}

/**
 * The stored mode that applies to this viewer. "Always allow" on a destructive
 * tool is the owner accepting the risk for their own account: it never lets the
 * page run destructive tools with another viewer's rights without asking.
 * A delegated Space runs as the owner, so there the owner's setting is the policy.
 */
export function modeForViewer(input: {
  effect: ToolEffect;
  storedMode: ApprovalMode | undefined;
  runsAsOwner: boolean;
}): ApprovalMode | undefined {
  if (input.effect === "destructive" && input.storedMode === "auto" && !input.runsAsOwner) return "ask";
  return input.storedMode;
}

export type CallDecision =
  | { outcome: "allow" }
  | { outcome: "confirm" };

/**
 * Decides one call. `confirmed` is true when the viewer confirmed this specific
 * call in the portal. Read tools always run.
 */
export function decideCall(input: {
  effect: ToolEffect;
  storedMode: ApprovalMode | undefined;
  confirmed: boolean;
}): CallDecision {
  if (input.effect === "read") return { outcome: "allow" };
  const mode = input.storedMode ?? defaultMode(input.effect);
  if (mode === "auto") return { outcome: "allow" };
  return input.confirmed ? { outcome: "allow" } : { outcome: "confirm" };
}
