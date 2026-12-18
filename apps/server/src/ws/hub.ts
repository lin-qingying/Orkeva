import type { EventBusPort } from '@orkeva/core';
import { WsClientFrameSchema, type GraphSubscriptionFrame, type WsServerEvent } from '@orkeva/shared';
import { WebSocket, type WebSocketServer } from 'ws';

interface ClientMeta {
  ws: WebSocket;
  subscribedTaskId: string | null;
  wantsGraphVersions: boolean;
}

export class WsHub implements EventBusPort {
  private readonly clients = new Set<ClientMeta>();

  public attach(wss: WebSocketServer): void {
    wss.on('connection', (ws) => {
      const meta: ClientMeta = { ws, subscribedTaskId: null, wantsGraphVersions: false };
      this.clients.add(meta);

      ws.on('message', (raw) => {
        try {
          const parsed = WsClientFrameSchema.safeParse(JSON.parse(String(raw)));
          if (parsed.success && parsed.data.type === 'subscribe') {
            const { taskId, requestId } = parsed.data;
            meta.subscribedTaskId = taskId;
            meta.wantsGraphVersions = taskId !== null && requestId !== undefined;
            if (taskId !== null && requestId !== undefined) {
              // The listener is registered before the same socket can see READY.
              this.sendGraphFrame(ws, { type: 'task.subscription.ready', taskId, requestId });
            }
          }
        } catch {
          // ignore invalid frames
        }
      });

      ws.on('error', () => ws.terminate());
      ws.on('close', () => {
        this.clients.delete(meta);
      });
    });
  }

  public getClientCount(): number {
    return this.clients.size;
  }

  /** Notify only opt-in subscribers; the durable state is recovered by a separate read. */
  public publishGraphVersion(watermark: Omit<Extract<GraphSubscriptionFrame, { type: 'graph.version.changed' }>, 'type'>): void {
    const { taskId, revision, generation } = watermark;
    for (const client of this.clients) {
      if (!client.wantsGraphVersions || client.subscribedTaskId !== taskId) continue;
      this.sendGraphFrame(client.ws, { type: 'graph.version.changed', taskId, revision, generation });
    }
  }

  private sendGraphFrame(ws: WebSocket, frame: GraphSubscriptionFrame): void {
    if (ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(frame));
    } catch {
      // A closed peer must not block committed graph updates or other peers.
    }
  }

  public emit(event: WsServerEvent): void {
    const taskId = event.type === 'task.updated' ? event.task.id : event.taskId;
    const payload = JSON.stringify(event);
    for (const client of this.clients) {
      if (client.ws.readyState !== WebSocket.OPEN) continue;
      if (!client.subscribedTaskId || client.subscribedTaskId !== taskId) continue;
      client.ws.send(payload);
    }
  }
}
