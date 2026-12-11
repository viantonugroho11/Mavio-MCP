import type { Principal } from "@mavio/core";

/**
 * Viewer email from the principal, lowercased. Missing email returns "" so every
 * email-based rule (shares, row filter, access requests) fails closed.
 */
export function emailOf(p: Principal): string {
  const e = (p.attributes as { email?: unknown } | undefined)?.email;
  return typeof e === "string" ? e.trim().toLowerCase() : "";
}
