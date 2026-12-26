import type { EventBusPort } from '@orkeva/core';
import { WsClientFrameSchema, type ChatActivity, type WsServerEvent } from '@orkeva/shared';
import { WebSocket, type WebSocketServer } from 'ws';

interface ClientMeta {
  ws: WebSocket;
  subscribedTaskId: string | null;
}

export class WsHub implements EventBusPort {
  private readonly clients = new Set<ClientMeta>();
  private chatActivityReader?: (taskId: string) => ChatActivity | null;

  public setChatActivityReader(reader: (taskId: string) => ChatActivity | null): void {
    this.chatActivityReader = reader;
  }

  public attach(wss: WebSocketServer): void {
    wss.on('connection', (ws) => {
      const meta: ClientMeta = { ws, subscribedTaskId: null };
      this.clients.add(meta);

      ws.on('message', (raw) => {
        try {
          const parsed = WsClientFrameSchema.safeParse(JSON.parse(String(raw)));
          if (parsed.success && parsed.data.type === 'subscribe') {
            meta.subscribedTaskId = parsed.data.taskId;
            // Reconcile the detail/subscribe race and reconnects. Only the
            // subscribed socket receives a read-only task activity snapshot.
            const taskId = meta.subscribedTaskId;
            const chatActivity = taskId ? this.chatActivityReader?.(taskId) : null;
            if (taskId && chatActivity && ws.readyState === WebSocket.OPEN) {
              ws.send(JSON.stringify({ type: 'chat.activity', taskId, timestamp: Date.now(), chatActivity } satisfies WsServerEvent));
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
