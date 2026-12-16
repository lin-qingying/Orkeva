import { EventEmitter, once } from 'node:events';
import fs from 'node:fs';
import { createServer } from 'node:http';
import { dirname } from 'node:path';
import { localPorts, TaskSummarySchema } from '@orkeva/shared';
import { Hono } from 'hono';
import { describe, expect, it, vi } from 'vitest';
import { WebSocket, WebSocketServer } from 'ws';
import { LocalAssetStore } from '../infrastructure/assets/asset-store.js';
import { LocalAccess } from '../infrastructure/http/local-access.js';
import { createAssetRoutes } from '../routes/assets.js';
import { WsHub } from '../ws/hub.js';

function fixture(api: number, web = api) {
  const access = new LocalAccess({ api, web });
  const app = new Hono();
  access.mount(app);
  app.get('/api/health', (c) => c.json({ ok: true }));
  const host = `127.0.0.1:${web}`;
  const origin = `http://${host}`;
  const readCode = () => fs.readFileSync(access.pairingPath, 'utf8').trim();
  const pair = async () => {
    const res = await app.request(origin + '/api/session', {
      method: 'POST',
      headers: { host, origin, 'X-Orkeva-Pair': readCode() },
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toContain('no-store');
    const { token } = (await res.json()) as { token: string };
    return { host, authorization: `Bearer ${token}` };
  };
  return { app, access, origin, pair, readCode };
}

describe('local workbench', () => {
  it('shares port settings across launch modes', () => {
    expect(localPorts({}, true)).toEqual({ api: 3210, web: 5173 });
    expect(localPorts({ PORT: '4381', ORKEVA_WEB_PORT: '6381' }, true)).toEqual({ api: 4381, web: 6381 });
    expect(localPorts({ PORT: '4381' }, false)).toEqual({ api: 4381, web: 4381 });
  });

  it('pairs two tabs via the development proxy and keeps each session usable', async () => {
    const { access, app, origin, pair, readCode } = fixture(4381, 6381);
    try {
      if (process.platform !== 'win32') {
        expect(fs.statSync(access.pairingPath).mode & 0o077).toBe(0);
        expect(fs.statSync(dirname(access.pairingPath)).mode & 0o077).toBe(0);
      }
      const before = readCode();
      const first = await pair();
      expect(readCode() !== before).toBe(true);
      const second = await pair();
      expect(first.authorization !== second.authorization).toBe(true);
      for (const headers of [first, second]) {
        // Browser same-origin GETs typically omit Origin.
        const res = await app.request(origin + '/api/health', { headers });
        expect(await res.json()).toEqual({ ok: true });
        expect(res.headers.get('Access-Control-Allow-Origin')).toBeNull();
        expect(res.headers.get('Set-Cookie')).toBeNull();
      }
    } finally {
      access.dispose();
    }
    expect(fs.existsSync(access.pairingPath)).toBe(false);
  });

  it('retrieves a saved browser screenshot through the paired asset route', async () => {
    const { access, app, origin, pair } = fixture(4383);
    try {
      const store = new LocalAssetStore(dirname(access.pairingPath));
      app.route('/api/assets', createAssetRoutes(store));
      const buffer = Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
        'base64',
      );
      const asset = await store.saveBuffer({
        taskId: 'canvas', fileName: 'preview.png', mimeType: 'image/png', buffer,
      });
      const res = await app.request(origin + asset.assetUrl, { headers: await pair() });
      expect(res.status).toBe(200);
      expect(res.headers.get('Content-Type')).toBe('image/png');
      expect(res.headers.get('Cache-Control')).toContain('no-store');
      expect(Buffer.from(await res.arrayBuffer())).toEqual(buffer);
    } finally {
      access.dispose();
    }
  });

  it('refreshes the on-disk code without a restart', async () => {
    vi.useFakeTimers();
    const { access, readCode, pair } = fixture(4382);
    try {
      const first = readCode();
      vi.advanceTimersByTime(10 * 60_000);
      expect(first !== readCode()).toBe(true);
      await pair();
    } finally {
      access.dispose();
      vi.useRealTimers();
    }
  });

  it('exchanges the session for a socket ticket and receives a subscribed task update', async () => {
    const server = createServer().listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing loopback address');
    const { access, app, origin, pair } = fixture(address.port);
    const hub = new WsHub();
    const wss = new WebSocketServer({ noServer: true, handleProtocols: () => 'orkeva.v1' });
    hub.attach(wss);
    server.on('upgrade', (req, socket, head) => access.upgrade(wss, req, socket, head));
    let client: WebSocket | undefined;
    try {
      const res = await app.request(origin + '/api/session/ws-ticket', {
        method: 'POST',
        headers: { ...await pair(), origin },
      });
      expect(res.status).toBe(200);
      const { ticket } = await res.json() as { ticket: string };
      const connected = once(wss, 'connection');
      client = new WebSocket(origin.replace('http:', 'ws:') + '/ws', ['orkeva.v1', ticket], { origin });
      await once(client, 'open');
      expect(client.protocol).toBe('orkeva.v1');
      const [peer] = await connected;
      const subscribed = once(peer as WebSocket, 'message');
      client.send(JSON.stringify({ type: 'subscribe', taskId: 'drawing' }));
      await subscribed;
      const received = once(client, 'message');
      const task = TaskSummarySchema.parse({
        id: 'drawing', projectId: null, title: 'Chart', status: 'idle', createdAt: 1, updatedAt: 2,
      });
      hub.emit({ type: 'task.updated', task, timestamp: 2 });
      const [raw] = await received;
      expect(JSON.parse(String(raw))).toEqual({ type: 'task.updated', task, timestamp: 2 });
    } finally {
      client?.terminate();
      for (const peer of wss.clients) peer.terminate();
      wss.close();
      server.close();
      access.dispose();
    }
  });

  it('routes local events to the selected task as a user switches the canvas', () => {
    const hub = new WsHub();
    const server = new EventEmitter();
    const delivered: string[] = [];
    const tab = Object.assign(new EventEmitter(), {
      readyState: WebSocket.OPEN,
      send: (raw: string) => delivered.push(JSON.parse(raw).taskId),
    });
    hub.attach(server as WebSocketServer);
    server.emit('connection', tab);
    const select = (taskId: string | null) => tab.emit('message', JSON.stringify({ type: 'subscribe', taskId }));
    const publish = (taskId: string) => hub.emit({
      type: 'chat.delta', taskId, messageId: 'm', timestamp: 1, delta: 'text',
    });
    select('a');
    publish('a');
    publish('b');
    select('b');
    publish('a');
    publish('b');
    select(null);
    publish('b');
    expect(delivered).toEqual(['a', 'b']);
  });
});
