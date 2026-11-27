import { useCallback, useEffect, useRef, useState } from "react";

export interface Resource<T> {
  status: "loading" | "ready" | "error";
  data: T | null;
  error: unknown | null;
  reloading: boolean;
  lastLoadedAt: number | null;
}

export interface UseResourceOptions {
  /**
   * KI-04 freshness: when set, the resource reloads itself on this interval
   * for as long as the component is mounted. Overlapping ticks are impossible
   * because the reload path is nonce-driven and the effect's cancellation
   * semantics already ignore stale completions; the interval simply re-enters
   * the same load effect. Timers are injected by the caller in tests.
   */
  refreshIntervalMs?: number;
  setIntervalFn?: (callback: () => void, ms: number) => unknown;
  clearIntervalFn?: (handle: unknown) => void;
}

export function useResource<T>(load: () => Promise<T>, options: UseResourceOptions = {}): [Resource<T>, () => void] {
  const [nonce, setNonce] = useState(0);
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const [state, setState] = useState<Resource<T>>({
    status: "loading",
    data: null,
    error: null,
    reloading: false,
    lastLoadedAt: null,
  });

  useEffect(() => {
    let cancelled = false;
    setState((current) => ({
      ...current,
      status: current.data === null ? "loading" : current.status,
      error: null,
      reloading: true,
    }));
    load().then(
      (data) => {
        if (cancelled) return;
        setState({ status: "ready", data, error: null, reloading: false, lastLoadedAt: Date.now() });
      },
      (error) => {
        if (cancelled) return;
        setState((current) => ({
          status: "error",
          data: current.data,
          error,
          reloading: false,
          lastLoadedAt: current.lastLoadedAt,
        }));
      },
    );
    return () => {
      cancelled = true;
    };
  }, [load, nonce]);

  const reload = useCallback(() => {
    setNonce((value) => value + 1);
  }, []);

  const { refreshIntervalMs } = options;
  useEffect(() => {
    if (refreshIntervalMs === undefined) return;
    const setIntervalFn = optionsRef.current.setIntervalFn ?? ((cb: () => void, ms: number) => setInterval(cb, ms));
    const clearIntervalFn = optionsRef.current.clearIntervalFn ?? ((handle: unknown) => clearInterval(handle as Parameters<typeof clearInterval>[0]));
    const handle = setIntervalFn(() => {
      setNonce((value) => value + 1);
    }, refreshIntervalMs);
    return () => {
      clearIntervalFn(handle);
    };
  }, [refreshIntervalMs]);

  return [state, reload];
}
