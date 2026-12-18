import { fileURLToPath } from 'node:url';
import { createAdaptorServer } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { join } from 'node:path';
import { WebSocketServer } from 'ws';
import { createServerApp } from './app.js';
import { LocalAccess } from './infrastructure/http/local-access.js';
import { requirePreviewPort, requirePreviewProfile } from './preview-profile.js';

async function main() {
  const root = fileURLToPath(new URL('../../web/dist/', import.meta.url));
  const dataDir = requirePreviewProfile(root, process.argv.slice(2), process.env);
  const port = requirePreviewPort(process.env);
  const hostname = '127.0.0.1';
  let activeFetch: Parameters<typeof createAdaptorServer>[0]['fetch'] | undefined;
  const server = createAdaptorServer({
    fetch: (request, env) => activeFetch?.(request, env) ?? new Response('Preview is starting.', { status: 503 }),
  });
  // Bind the actual serving socket before starting SQLite or storing a pairing
  // code. A separate availability probe would have a race on an occupied port.
  await new Promise<void>((resolve, reject) => {
    const failed = (error: NodeJS.ErrnoException) =>
      reject(error.code === 'EADDRINUSE' ? new Error(`Preview port ${port} is already in use.`) : error);
    server.once('error', failed);
    server.listen({ host: hostname, port, exclusive: true }, () => {
      server.off('error', failed);
      resolve();
    });
  });

  // Internal reuse only. The ordinary environment setting was rejected above.
  let access: LocalAccess;
  let application: Awaited<ReturnType<typeof createServerApp>>;
  try {
    process.chdir(join(dataDir, 'workspace'));
    process.env.ORKEVA_DATA_DIR = dataDir;
    access = new LocalAccess({ api: port, web: port });
    process.once('exit', () => access.dispose());
    application = await createServerApp(access);
  } catch (error) {
    server.close();
    throw error;
  }
  const { app, wsHub, db, dbPath, mcpManager, terminalManager } = application;

  app.get('/', serveStatic({ root, path: 'index.html' }));
  app.get('/example.json', serveStatic({ root, path: 'example.json' }));
  app.get('/assets/*', serveStatic({ root }));

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: 16 * 1024,
    handleProtocols: () => 'orkeva.v1',
  });
  wsHub.attach(wss);
  server.on('upgrade', (request, socket, head) => {
    access.upgrade(wss, request, socket, head);
  });

  activeFetch = app.fetch;
  console.log(`[orkeva:server] workbench: http://${hostname}:${port}/`);
  console.log(`[orkeva:server] pairing code file: ${access.pairingPath}`);
  console.log(`[orkeva:server] sqlite database: ${dbPath}`);

  let shuttingDown = false;
  const shutdown = () => {
    // A watcher and the terminal may both forward a shutdown signal.
    if (shuttingDown) return;
    shuttingDown = true;
    access.dispose();
    terminalManager.shutdownAll();
    mcpManager.shutdown();
    for (const client of wss.clients) client.terminate();
    wss.close();
    server.close();
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

void main().catch((error: unknown) => {
  console.error('[orkeva:preview]', error instanceof Error ? error.message : 'Preview startup failed.');
  process.exitCode = 1;
});
