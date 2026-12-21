import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { localPorts } from '@orkeva/shared';
import { WebSocketServer } from 'ws';
import { createServerApp } from './app.js';
import { closeNativeWorkspacePicker } from './infrastructure/fs/native-workspace-picker.js';
import { closeWorkspacePicker, warmWorkspacePicker } from './infrastructure/fs/workspace-picker.js';

async function main() {
  const dev = process.argv.includes('--dev');
  const ports = localPorts(process.env, dev);
  const { app, wsHub, db, dbPath, mcpManager, terminalManager } = await createServerApp();
  void warmWorkspacePicker();

  if (!dev) {
    const root = fileURLToPath(new URL('../../web/dist/', import.meta.url));
    if (existsSync(root + 'index.html')) {
      app.get('/', serveStatic({ root, path: 'index.html' }));
      app.get('/example.json', serveStatic({ root, path: 'example.json' }));
      app.get('/assets/*', serveStatic({ root }));
    } else {
      console.warn('[orkeva:server] Web UI not built. Run pnpm build from the repository root.');
    }
  }

  const hostname = '127.0.0.1';
  const server = serve({ fetch: app.fetch, hostname, port: ports.api }, () => {
    console.log(`[orkeva:server] workbench: http://${hostname}:${ports.web}/`);
    console.log(`[orkeva:server] sqlite database: ${dbPath}`);
  });

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
    handleProtocols: () => 'orkeva.v1',
  });
  wsHub.attach(wss);
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== '/ws') {
      socket.destroy();
      return;
    }
    wss.handleUpgrade(request, socket, head, (ws) => {
      wss.emit('connection', ws, request);
    });
  });

  let shuttingDown = false;
  const shutdown = () => {
    // A watcher and the terminal may both forward a shutdown signal.
    if (shuttingDown) return;
    shuttingDown = true;
    terminalManager.shutdownAll();
    mcpManager.shutdown();
    closeNativeWorkspacePicker();
    closeWorkspacePicker();
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main();
