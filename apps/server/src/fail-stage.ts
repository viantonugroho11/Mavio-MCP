import { MavioError } from "@mavio/core";

/** The caller's arguments cannot be turned into a backend request. */
export class RequestBuildError extends MavioError {
  constructor(message: string) {
    super(message, "ROUTER_BAD_ARGS");
  }
}

const BAD_ARGUMENT_CODES = new Set(["ROUTER_BAD_ARGS", "NOSQL_BAD_FILTER", "NOSQL_BAD_ARGS"]);
const BLOCKED_BY_CONFIG_CODES = new Set(["SQL_TABLE_DENIED", "NOSQL_COLLECTION_DENIED", "NOSQL_TOPIC_DENIED"]);

export function isBadArguments(err: unknown): boolean {
  return err instanceof MavioError && BAD_ARGUMENT_CODES.has(err.code);
}

/**
 * True when the call failed before it reached the backend (ADR-020
 * `transform_request`). These must not count against the backend's breaker.
 */
export function isRequestBuildFailure(err: unknown): boolean {
  return isBadArguments(err) || (err instanceof MavioError && BLOCKED_BY_CONFIG_CODES.has(err.code));
}
