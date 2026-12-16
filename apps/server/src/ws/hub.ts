import type { EventBusPort } from '@orkeva/core';
import { WsClientFrameSchema, type WsServerEvent } from '@orkeva/shared';
import { WebSocket, type WebSocketServer } from 'ws';

interface ClientMeta {
  ws: WebSocket;
  subscribedTaskId: string | null;
}

export class WsHub implements EventBusPort {
  private readonly clients = new Set<ClientMeta>();

  public attach(wss: WebSocketServer): void {
    wss.on('connection', (ws) => {
      const meta: ClientMeta = { ws, subscribedTaskId: null };
      this.clients.add(meta);

      ws.on('message', (raw) => {
        try {
          const parsed = WsClientFrameSchema.safeParse(JSON.parse(String(raw)));
          if (parsed.success && parsed.data.type === 'subscribe') {
            meta.subscribedTaskId = parsed.data.taskId;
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
