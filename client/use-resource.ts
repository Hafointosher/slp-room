import { useCallback, useEffect, useState } from "react";

export interface Resource<T> {
  status: "loading" | "ready" | "error";
  data: T | null;
  error: unknown | null;
  reloading: boolean;
  lastLoadedAt: number | null;
}

export function useResource<T>(load: () => Promise<T>): [Resource<T>, () => void] {
  const [nonce, setNonce] = useState(0);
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

  return [state, reload];
}
