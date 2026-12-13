import { serve } from '@hono/node-server';
import { WebSocketServer } from 'ws';
import { createServerApp } from './app.js';

const PORT = Number(process.env.PORT ?? 3210);

async function main() {
  const { app, wsHub, db, dbPath, mcpManager, terminalManager } = await createServerApp();

  const server = serve({ fetch: app.fetch, port: PORT }, (info) => {
    console.log(`[orkeva:server] listening on http://localhost:${info.port}`);
    console.log(`[orkeva:server] sqlite database: ${dbPath}`);
  });

  const wss = new WebSocketServer({ noServer: true });
  wsHub.attach(wss);

  server.on('upgrade', (request, socket, head) => {
    const url = request.url ?? '';
    if (url.startsWith('/ws')) {
      wss.handleUpgrade(request, socket, head, (ws) => {
        wss.emit('connection', ws, request);
      });
    } else {
      socket.destroy();
    }
  });

  const shutdown = () => {
    terminalManager.shutdownAll();
    mcpManager.shutdown();
    wss.close();
    server.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
