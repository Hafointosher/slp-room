type RefreshListener = (workspaceId: string) => void;

const listeners = new Set<RefreshListener>();

export function subscribeSlpRefresh(listener: RefreshListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function requestSlpRefresh(workspaceId: string): void {
  for (const listener of [...listeners]) listener(workspaceId);
}
