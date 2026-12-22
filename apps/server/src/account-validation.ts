import { BadRequestException } from "@nestjs/common";

/** Lowercase slug: letters, digits, `-`, `_`. No dots or @ (selector delimiters). */
export const ACCOUNT_LABEL_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;

const ALLOWED_KEYS: Record<string, ReadonlySet<string>> = {
  http: new Set(["url", "headers"]),
  sse: new Set(["url", "headers"]),
  stdio: new Set(["command", "args", "env"]),
};

const REDACTED = "***";

export function validateAccountLabel(label: unknown): string {
  if (typeof label !== "string" || !ACCOUNT_LABEL_RE.test(label)) {
    throw new BadRequestException(
      "label must be 1-63 chars: lowercase letters, digits, '-' or '_', starting with a letter or digit",
    );
  }
  return label;
}

/**
 * Validate per-account transport overrides against the server's transport type.
 * Only keys that make sense for that transport are accepted, so an account can
 * re-point the URL (http/sse) or the process env (stdio) but cannot change the
 * transport type itself.
 */
export function validateOverrides(input: unknown, transportType: string): Record<string, unknown> {
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new BadRequestException("transportOverrides must be an object");
  }
  const allowed = ALLOWED_KEYS[transportType] ?? new Set<string>();
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    if (!allowed.has(key)) {
      throw new BadRequestException(`override '${key}' is not allowed for ${transportType} transport`);
    }
    out[key] = checkValue(key, value);
  }
  return out;
}

function checkValue(key: string, value: unknown): unknown {
  switch (key) {
    case "url":
      if (typeof value !== "string" || !/^https?:\/\//.test(value)) {
        throw new BadRequestException("url must be an http(s) URL");
      }
      return value;
    case "command":
      if (typeof value !== "string" || !value) throw new BadRequestException("command must be a non-empty string");
      return value;
    case "args":
      if (!Array.isArray(value) || !value.every((a) => typeof a === "string")) {
        throw new BadRequestException("args must be an array of strings");
      }
      return value;
    case "headers":
    case "env":
      if (!isStringRecord(value)) throw new BadRequestException(`${key} must be an object of string values`);
      return value;
    default:
      throw new BadRequestException(`unsupported override '${key}'`);
  }
}

/** Mask header and env values so secrets never leave the API. Keys stay visible. */
export function redactOverrides(overrides: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...overrides };
  for (const key of ["headers", "env"] as const) {
    const rec = overrides[key];
    if (isStringRecord(rec)) out[key] = Object.fromEntries(Object.keys(rec).map((k) => [k, REDACTED]));
  }
  return out;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return (
    typeof value === "object" &&
    value !== null &&
    !Array.isArray(value) &&
    Object.values(value).every((v) => typeof v === "string")
  );
}

/**
 * Secrets come back masked ("***"). When a PATCH sends the masked value back
 * unchanged, keep the stored value for that key instead of overwriting it with
 * the literal mask. Only headers and env are affected.
 */
export function restoreMaskedSecrets(
  input: unknown,
  existing: Record<string, unknown>,
): unknown {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return input;
  const out: Record<string, unknown> = { ...(input as Record<string, unknown>) };
  for (const key of ["headers", "env"] as const) {
    const next = out[key];
    if (!isStringRecord(next)) continue;
    const prev = isStringRecord(existing[key]) ? (existing[key] as Record<string, string>) : {};
    out[key] = Object.fromEntries(
      Object.entries(next).map(([k, v]) => [k, v === REDACTED && k in prev ? prev[k] : v]),
    );
  }
  return out;
}
