import { WsServerEventSchema, type WsServerEvent } from '@orkeva/shared';

type EventListener = (event: WsServerEvent) => void;
type StatusListener = (connected: boolean) => void;

class OrkevaWsClient {
  private ws: WebSocket | null = null;
  private subscribedTaskId: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private readonly listeners = new Set<EventListener>();
  private readonly statusListeners = new Set<StatusListener>();

  public connect() {
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    this.disposed = false;
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${protocol}//${window.location.host}/ws`;
    const ws = new WebSocket(url);
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.notifyStatus(true);
      this.sendSubscribe();
    };

    ws.onmessage = (msg) => {
      if (this.ws !== ws) return;
      try {
        const parsed = WsServerEventSchema.safeParse(JSON.parse(String(msg.data)));
        if (parsed.success) {
          for (const listener of this.listeners) listener(parsed.data);
        }
      } catch {
        // ignore invalid event
      }
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.notifyStatus(false);
      this.ws = null;
      if (!this.disposed) {
        this.reconnectTimer = setTimeout(() => {
          this.reconnectTimer = null;
          this.connect();
        }, 1500);
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      ws.close();
    };
  }

  public disconnect() {
    this.disposed = true;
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
    }
  }

  public subscribeTask(taskId: string | null) {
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

export const wsClient = new OrkevaWsClient();
