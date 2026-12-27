export type OwnedSnapshotState<Snapshot, Mutation extends string> = {
  snapshot: Snapshot | null;
  phase: 'idle' | 'loading' | 'ready' | 'error';
  failure?: 'read' | Mutation;
  pending: Mutation | null;
  configurationPending: number;
};

type SnapshotRequests<Snapshot, Mutation extends string, Receipt> = {
  read(): Promise<Snapshot>;
  mutate(action: Mutation): Promise<Receipt>;
  snapshotFromReceipt(receipt: Receipt): Snapshot;
};

/** An authoritative snapshot shared across view visits. A write retires earlier
 * observations and owns the resource through its receipt. A new view may read
 * after it settles; an old view's GET never publishes into a new visit. */
export function createOwnedSnapshotResource<Snapshot, Mutation extends string, Receipt>(
  requests: SnapshotRequests<Snapshot, Mutation, Receipt>,
) {
  let state: OwnedSnapshotState<Snapshot, Mutation> = {
    snapshot: null, phase: 'idle', pending: null, configurationPending: 0,
  };
  const views = new Set<symbol>();
  const listeners = new Set<() => void>();
  let latest: symbol | null = null;
  let reading: symbol | null = null;
  let writing: symbol | null = null;
  let deferredRead = false;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;

  const publish = (patch: Partial<OwnedSnapshotState<Snapshot, Mutation>>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const read = async (): Promise<void> => {
    if (!views.size) return;
    if (writing) { deferredRead = true; return; }
    if (reading && latest === reading) return;
    const ticket = Symbol('snapshot read');
    reading = latest = ticket;
    publish({ phase: 'loading', failure: undefined });
    try {
      const snapshot = await requests.read();
      if (latest === ticket && views.size) publish({ snapshot, phase: 'ready', failure: undefined });
    } catch {
      if (latest === ticket && views.size) publish({ phase: 'error', failure: 'read' });
    } finally {
      if (reading === ticket) reading = null;
    }
  };

  // Existing settings synchronization is asynchronous. Retire the old
  // observation at acknowledgement, then retain the existing refresh
  // scheduling policy; no arbitrary delay is needed for GET/POST ordering.
  const configurationChanged = (refreshDelay: number) => {
    latest = null;
    if (refreshTimer) clearTimeout(refreshTimer);
    refreshTimer = null;
    if (!views.size) return;
    publish({ phase: 'loading', failure: undefined });
    if (writing) deferredRead = true;
    else refreshTimer = setTimeout(() => {
      refreshTimer = null;
      void read();
    }, refreshDelay);
  };

  return {
    getSnapshot: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    mount() {
      const visit = Symbol('snapshot visit');
      views.add(visit);
      void read();
      return () => {
        views.delete(visit);
        if (views.size) return;
        // A retired view's GET must not publish into a later section visit.
        if (reading && latest === reading) latest = null;
        reading = null;
        deferredRead = false;
        if (refreshTimer) clearTimeout(refreshTimer);
        refreshTimer = null;
        // A deliberately submitted mutation remains single-flight across visits.
      };
    },
    read,
    async mutate(action: Mutation): Promise<Receipt | null> {
      if (!views.size || writing || state.configurationPending) return null;
      const ticket = Symbol('snapshot mutation');
      writing = latest = ticket;
      publish({ pending: action, phase: 'loading', failure: undefined });
      try {
        const receipt = await requests.mutate(action);
        const snapshot = requests.snapshotFromReceipt(receipt);
        if (latest !== ticket) return null;
        publish({ snapshot, phase: 'ready', failure: undefined });
        return receipt;
      } catch {
        if (latest === ticket) publish({ phase: 'error', failure: action });
        return null;
      } finally {
        if (writing === ticket) {
          writing = null;
          const refresh = deferredRead;
          deferredRead = false;
          publish({ pending: null });
          if (refresh && views.size) void read();
        }
      }
    },
    beginConfiguration(): ((accepted: boolean, refreshDelay: number) => void) | null {
      if (writing) return null;
      publish({ configurationPending: state.configurationPending + 1 });
      let finished = false;
      return (accepted, refreshDelay) => {
        if (finished) return;
        finished = true;
        if (accepted) configurationChanged(refreshDelay);
        publish({ configurationPending: state.configurationPending - 1 });
      };
    },
  };
}
