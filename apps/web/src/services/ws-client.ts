import { sessionFetch } from './local-session';
import { WsServerEventSchema, type WsServerEvent } from '@orkeva/shared';

type EventListener = (event: WsServerEvent) => void;
type StatusListener = (connected: boolean) => void;

class OrkevaWsClient {
  private ws: WebSocket | null = null;
  private subscribedTaskId: string | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pending: AbortController | null = null;
  private disposed = false;
  private reconnectDelay = 1500;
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
      this.ws = null;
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
