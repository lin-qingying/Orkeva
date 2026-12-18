import { sessionFetch } from './local-session';
import {
  GraphSubscriptionFrameSchema, WsServerEventSchema, type GraphSubscriptionFrame, type WsClientFrame, type WsServerEvent,
} from '@orkeva/shared';

type EventListener = (event: WsServerEvent) => void;
type StatusListener = (connected: boolean) => void;
type GraphSubscribe = WsClientFrame & { taskId: string; requestId: string };
type GraphSocketOwner = {
  opened(socket: WebSocket): void;
  closed(socket: WebSocket): void;
  frame(socket: WebSocket, frame: GraphSubscriptionFrame): void;
};

class OrkevaWsClient {
  private ws: WebSocket | null = null;
  private subscribedTaskId: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pending: AbortController | null = null;
  private disposed = false;
  private reconnectDelay = 1500;
  private readonly listeners = new Set<EventListener>();
  private readonly statusListeners = new Set<StatusListener>();

  constructor(private readonly graphOwner?: GraphSocketOwner) {}

  public connect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    if (this.pending) return;
    this.disposed = false;
    this.pending = new AbortController();
    void this.open(this.pending.signal);
  }

  private async open(signal: AbortSignal) {
    let ws: WebSocket;
    try {
      const response = await sessionFetch('/api/session/ws-ticket', { method: 'POST', signal });
      if (!response.ok) throw new Error('Unable to obtain a socket ticket');
      const { ticket }: { ticket: string } = await response.json();
      if (signal.aborted) return;
      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      ws = new WebSocket(`${protocol}//${window.location.host}/ws`, ['orkeva.v1', ticket]);
      this.ws = ws;
    } catch {
      if (!signal.aborted) this.reconnect();
      return;
    } finally {
      if (this.pending?.signal === signal) this.pending = null;
    }

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.reconnectDelay = 1500;
      this.notifyStatus(true);
      // One subscription owner for the lifetime of this client. A bare legacy
      // subscribe sent after the opt-in frame would undo server registration.
      if (this.graphOwner) {
        if (this.ws === ws) this.graphOwner.opened(ws);
      } else {
        this.sendSubscribe();
      }
    };

    ws.onmessage = (msg) => {
      if (this.ws !== ws) return;
      try {
        const frame: unknown = JSON.parse(String(msg.data));
        const parsed = WsServerEventSchema.safeParse(frame);
        if (parsed.success) {
          for (const listener of this.listeners) listener(parsed.data);
        } else if (this.graphOwner) {
          const graph = GraphSubscriptionFrameSchema.safeParse(frame);
          if (graph.success) this.graphOwner.frame(ws, graph.data);
        }
      } catch {
        // ignore invalid event
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.graphOwner?.closed(ws);
      this.reconnect();
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      ws.close();
    };
  }

  private reconnect() {
    this.notifyStatus(false);
    if (this.disposed) return;
    this.reconnectTimer = setTimeout(() => this.connect(), this.reconnectDelay);
    this.reconnectDelay = Math.min(30_000, this.reconnectDelay * 2);
  }

  public disconnect() {
    this.disposed = true;
    this.reconnectDelay = 1500;
    this.pending?.abort();
    this.pending = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    const prev = this.ws;
    this.ws = null;
    if (prev) {
      prev.onopen = null;
      prev.onmessage = null;
      prev.onclose = null;
      prev.onerror = null;
      prev.close();
      this.graphOwner?.closed(prev);
    }
  }

  public subscribeGraph(socket: WebSocket, frame: GraphSubscribe) {
    if (!this.graphOwner || this.ws !== socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error('Graph subscription socket is no longer open');
    }
    socket.send(JSON.stringify(frame));
  }

  public clearGraphSubscription(socket: WebSocket) {
    if (!this.graphOwner || this.ws !== socket || socket.readyState !== WebSocket.OPEN) return;
    try {
      socket.send(JSON.stringify({ type: 'subscribe', taskId: null }));
    } catch {
      // Do not leave the previous task selected on a connection we cannot update.
      socket.close();
    }
  }

  public subscribeTask(taskId: string | null) {
    if (this.graphOwner) throw new Error('This socket uses graph subscriptions');
    this.subscribedTaskId = taskId;
    this.sendSubscribe();
  }

  public onEvent(listener: EventListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  public onStatus(listener: StatusListener): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private sendSubscribe() {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'subscribe', taskId: this.subscribedTaskId }));
    }
  }

  private notifyStatus(connected: boolean) {
    for (const listener of this.statusListeners) listener(connected);
  }
}

type SocketLifecycle = Pick<OrkevaWsClient, 'connect' | 'disconnect' | 'onEvent' | 'onStatus'>;

export const wsClient: SocketLifecycle & Pick<OrkevaWsClient, 'subscribeTask'> = new OrkevaWsClient();

/** No default caller; preserves one WS client but selects a different subscription owner. */
export function createGraphOwnedWsClient(owner: GraphSocketOwner):
  SocketLifecycle & Pick<OrkevaWsClient, 'subscribeGraph' | 'clearGraphSubscription'> {
  return new OrkevaWsClient(owner);
}
