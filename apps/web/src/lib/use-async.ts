"use client";

import { useCallback, useEffect, useRef, useState, type DependencyList } from "react";
import { ApiStatusError } from "./api";

export interface AsyncState<T> {
  data: T | undefined;
  error: string | null;
  loading: boolean;
  reload: () => Promise<void>;
}

/** Plain copy for a failed call; never a raw stack. */
export function describeError(e: unknown): string {
  if (e instanceof ApiStatusError) {
    if (e.status === 401) return "Your session ended. Sign in again to continue.";
    if (e.status === 403) return "Your role does not allow this. Ask a workspace admin for access.";
    if (e.status === 404) return "Not found. It may have been removed.";
    return e.message;
  }
  if (e instanceof TypeError) return "Could not reach the Mavio server. Check that it is running, then retry.";
  return e instanceof Error ? e.message : String(e);
}

/** Runs `fn` on mount and whenever `deps` change; ignores results from stale runs. */
export function useAsync<T>(fn: () => Promise<T>, deps: DependencyList): AsyncState<T> {
  const [data, setData] = useState<T | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const run = useRef(0);
  const fnRef = useRef(fn);
  fnRef.current = fn;

  const reload = useCallback(async () => {
    const id = ++run.current;
    setLoading(true);
    setError(null);
    try {
      const v = await fnRef.current();
      if (id === run.current) setData(v);
    } catch (e) {
      if (id === run.current) setError(describeError(e));
    } finally {
      if (id === run.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);

  return { data, error, loading, reload };
}
