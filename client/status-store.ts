import { useSyncExternalStore } from "react";
import { useRpc } from "@getpaseo/plugin/client";
import type { RpcOutput } from "@getpaseo/plugin";
// @ts-ignore Node strip-types requires .ts specifiers in this no-build workspace.
import { slpStatusRpc } from "./rpc.ts";
// @ts-ignore
import { subscribeSlpRefresh } from "./refresh-bus.ts";

export type SlpStatusSnapshot = RpcOutput<typeof slpStatusRpc>;

export interface SlpStatusState {
  status: "idle" | "loading" | "ready" | "error";
  data: SlpStatusSnapshot | null;
  error: unknown | null;
  fetchedAt: number | null;
}

export interface SlpStatusStoreDeps {
  fetch(): Promise<SlpStatusSnapshot>;
  now?(): number;
  ttlMs?: number;
  subscribeRefresh?(listener: () => void): () => void;
}

export function createSlpStatusStore(deps: SlpStatusStoreDeps) {
  const ttlMs = deps.ttlMs ?? 15_000;
  const now = deps.now ?? Date.now;
  let state: SlpStatusState = { status: "idle", data: null, error: null, fetchedAt: null };
  let inflight: Promise<void> | null = null;
  const listeners = new Set<() => void>();

  const emit = () => {
    for (const listener of [...listeners]) listener();
  };
  const set = (next: SlpStatusState) => {
    state = next;
    emit();
  };

  function runFetch(): Promise<void> {
    if (inflight) return inflight;
    set({ ...state, status: state.data === null ? "loading" : state.status });
    inflight = deps
      .fetch()
      .then((data) => set({ status: "ready", data, error: null, fetchedAt: now() }))
      .catch((error) => set({ status: "error", data: state.data, error, fetchedAt: now() }))
      .finally(() => {
        inflight = null;
      });
    return inflight;
  }

  function ensureFresh(): Promise<void> {
    const fresh =
      state.fetchedAt !== null && state.status !== "error" && now() - state.fetchedAt < ttlMs;
    return fresh ? Promise.resolve() : runFetch();
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    void ensureFresh();
    return () => {
      listeners.delete(listener);
    };
  }

  function invalidate(): void {
    state = { status: "idle", data: null, error: null, fetchedAt: null };
    emit();
    void ensureFresh();
  }

  const detachRefresh = deps.subscribeRefresh ? deps.subscribeRefresh(() => invalidate()) : null;

  return {
    subscribe,
    getState: () => state,
    ensureFresh,
    invalidate,
    dispose() {
      detachRefresh?.();
      listeners.clear();
    },
  };
}

export type SlpStatusStore = ReturnType<typeof createSlpStatusStore>;
export type SlpWorkspaceSummary = SlpStatusSnapshot["workspaces"][number];

export function findWorkspaceSummary(
  snapshot: SlpStatusSnapshot | null | undefined,
  workspaceId: string | null | undefined,
): SlpWorkspaceSummary | null {
  if (snapshot == null || workspaceId == null) return null;
  return snapshot.workspaces.find((entry) => entry.workspace.workspaceId === workspaceId) ?? null;
}

let sharedStore: SlpStatusStore | null = null;
let latestFetch: (() => Promise<SlpStatusSnapshot>) | null = null;

function getSharedStore(): SlpStatusStore {
  if (!sharedStore) {
    sharedStore = createSlpStatusStore({
      fetch: () => {
        if (!latestFetch) return Promise.reject(new Error("slp status store unbound"));
        return latestFetch();
      },
      subscribeRefresh: (listener) => subscribeSlpRefresh(listener),
    });
  }
  return sharedStore;
}

export function useSlpGlobalStatus() {
  const call = useRpc(slpStatusRpc);
  latestFetch = () => call({});
  const store = getSharedStore();
  const state = useSyncExternalStore(store.subscribe, store.getState);
  return { state, invalidate: store.invalidate };
}

export function useWorkspaceSlpSummary(workspaceId: string | null | undefined): {
  summary: SlpWorkspaceSummary | null;
  state: SlpStatusState;
} {
  const { state } = useSlpGlobalStatus();
  return { summary: findWorkspaceSummary(state.data, workspaceId), state };
}
