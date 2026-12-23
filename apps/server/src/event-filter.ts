import { MavioError } from "@mavio/core";

interface Condition {
  path: string[];
  value: string;
}

/**
 * A route's `match.filter`: `path=value` conditions separated by commas, all of
 * which must hold, e.g. `type=order.created,data.region=eu`.
 */
export function parseFilter(filter: string | undefined): Condition[] {
  if (!filter?.trim()) return [];
  return filter.split(",").map((part) => {
    const eq = part.indexOf("=");
    const path = part.slice(0, eq).trim();
    if (eq === -1 || !path) throw new MavioError(`filter condition "${part.trim()}" is not path=value`, "EVENT_BAD_FILTER");
    return { path: path.split("."), value: part.slice(eq + 1).trim() };
  });
}

export function matchesFilter(conditions: Condition[], body: unknown): boolean {
  return conditions.every(({ path, value }) => {
    let at: unknown = body;
    for (const key of path) {
      if (at === null || typeof at !== "object" || !Object.hasOwn(at, key)) return false;
      at = (at as Record<string, unknown>)[key];
    }
    return typeof at !== "object" && String(at) === value;
  });
}
