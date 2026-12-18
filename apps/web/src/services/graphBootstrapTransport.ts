import { GraphBootstrap, type GraphBootstrapClock, type GraphBootstrapState } from '../stores/graphBootstrap';
import { apiClient } from './api-client';
import { createGraphOwnedWsClient } from './ws-client';

const browserClock: GraphBootstrapClock = {
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (timer) => window.clearTimeout(timer),
};

/**
 * Explicit opt-in for a consumer's sole socket, not a second connection beside
 * its legacy client. No app singleton, route or store instantiates this adapter.
 */
export function createGraphBootstrapTransport(options: {
  clock?: GraphBootstrapClock;
  limits?: ConstructorParameters<typeof GraphBootstrap>[1];
  onState?: (state: GraphBootstrapState) => void;
} = {}) {
  let registeredSocket: WebSocket | null = null;
  let disposed = false;
  const ws = createGraphOwnedWsClient({
    opened: (socket) => {
      if (!disposed) bootstrap.attachSocket(socket);
    },
    closed: (socket) => {
      if (registeredSocket === socket) registeredSocket = null;
      bootstrap.detachSocket(socket);
    },
    frame: (socket, frame) => {
      if (!disposed) bootstrap.receive(socket, frame);
    },
  });

  const bootstrap = new GraphBootstrap<WebSocket>({
    clock: options.clock ?? browserClock,
    subscribe(socket, frame) {
      ws.subscribeGraph(socket, frame);
      registeredSocket = socket;
    },
    read: ({ taskId, signal }) => apiClient.getTaskGraphSnapshot(taskId, signal),
    onState: options.onState,
  }, options.limits);

  return {
    connect: () => { if (!disposed) ws.connect(); },
    openTask(taskId: string | null) {
      if (disposed) return;
      const previouslyRegistered = registeredSocket;
      try {
        bootstrap.openTask(taskId);
      } finally {
        // Do not overwrite a newer task chosen synchronously by an idle observer.
        if (taskId === null && bootstrap.getState().phase === 'idle' &&
            previouslyRegistered && registeredSocket === previouslyRegistered) {
          registeredSocket = null;
          ws.clearGraphSubscription(previouslyRegistered);
        }
      }
    },
    retry: () => !disposed && bootstrap.retry(),
    getState: () => bootstrap.getState(),
    onEvent: (listener: Parameters<typeof ws.onEvent>[0]) => ws.onEvent(listener),
    onStatus: (listener: Parameters<typeof ws.onStatus>[0]) => ws.onStatus(listener),
    dispose() {
      if (disposed) return;
      disposed = true;
      try {
        bootstrap.openTask(null);
      } finally {
        // Closing the socket also clears its server subscription.
        ws.disconnect();
      }
    },
  };
}
