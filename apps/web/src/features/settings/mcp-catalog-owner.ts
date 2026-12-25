import type { McpCatalogSnapshot } from '../../services/mcp-tool-catalog';

export type McpCatalogState = {
  snapshot: McpCatalogSnapshot | null;
  phase: 'idle' | 'loading' | 'ready' | 'error';
  failure?: 'read' | 'reconnect';
  reconnecting: boolean;
  configurationPending: number;
};

type CatalogRequests = {
  read(): Promise<McpCatalogSnapshot>;
  reconnect(): Promise<McpCatalogSnapshot>;
};

/**
 * One runtime catalog, shared by Settings section visits. GET never starts
 * external services. A deliberate reconnect owns the resource until its
 * POST settles, even if the user leaves and reopens the section.
 */
export function createMcpCatalogResource(requests: CatalogRequests) {
  let state: McpCatalogState = {
    snapshot: null, phase: 'idle', reconnecting: false, configurationPending: 0,
  };
  const views = new Set<symbol>();
  const listeners = new Set<() => void>();
  let latest: symbol | null = null;
  let reading: symbol | null = null;
  let reconnecting: symbol | null = null;
  let deferredRead = false;
  let refreshTimer: ReturnType<typeof setTimeout> | null = null;

  const publish = (patch: Partial<McpCatalogState>) => {
    state = { ...state, ...patch };
    for (const listener of listeners) listener();
  };

  const read = async (): Promise<void> => {
    if (!views.size) return;
    if (reconnecting) { deferredRead = true; return; }
    if (reading && latest === reading) return;
    const ticket = Symbol('catalog read');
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
    if (reconnecting) deferredRead = true;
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
      const visit = Symbol('catalog view');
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
        // A POST already deliberately submitted remains single-flight until
        // receipt. Its runtime data is resource-owned, its toast view-owned.
      };
    },
    read,
    async reconnect(): Promise<McpCatalogSnapshot | null> {
      if (!views.size || reconnecting || state.configurationPending) return null;
      const ticket = Symbol('catalog reconnect');
      reconnecting = latest = ticket;
      publish({ reconnecting: true, phase: 'loading', failure: undefined });
      try {
        const snapshot = await requests.reconnect();
        if (latest !== ticket) return null;
        publish({ snapshot, phase: 'ready', failure: undefined });
        return snapshot;
      } catch {
        if (latest === ticket) publish({ phase: 'error', failure: 'reconnect' });
        return null;
      } finally {
        if (reconnecting === ticket) {
          reconnecting = null;
          const refresh = deferredRead;
          deferredRead = false;
          publish({ reconnecting: false });
          if (refresh && views.size) void read();
        }
      }
    },
    beginConfiguration(): ((accepted: boolean, refreshDelay: number) => void) | null {
      if (reconnecting) return null;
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
