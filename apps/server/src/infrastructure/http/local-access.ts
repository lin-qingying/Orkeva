import { randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import type { Hono } from 'hono';
import type { WebSocketServer } from 'ws';

const PAIR_LIFETIME = 10 * 60_000;
const SESSION_LIFETIME = 12 * 60 * 60_000;
const TICKET_LIFETIME = 30_000;

interface Session {
  host: string;
  expiresAt: number;
}

/** A single local OS user's control plane. No credentials in URLs, cookies or logs. */
export class LocalAccess {
  private readonly hosts = new Set<string>();
  private readonly sessions = new Map<string, Session>();
  private readonly tickets = new Map<string, { session: Session; expiresAt: number }>();
  private readonly directory = fs.mkdtempSync(path.join(tmpdir(), 'orkeva-'));
  readonly pairingPath = path.join(this.directory, 'pairing-code.txt');
  private code = '';
  private codeExpiresAt = 0;
  private renew?: NodeJS.Timeout;
  private disposed = false;

  constructor(ports: { api: number; web: number }) {
    for (const port of [ports.api, ports.web]) {
      for (const name of ['localhost', '127.0.0.1']) {
        this.hosts.add(new URL(`http://${name}:${port}`).host);
      }
    }
    try {
      this.rotateCode();
    } catch (error) {
      this.dispose();
      throw error;
    }
  }

  // A newly created owner-private directory keeps the code outside the app,
  // its logs and static assets. Replace atomically, including after each use.
  private rotateCode() {
    const code = randomBytes(24).toString('base64url');
    const staging = this.pairingPath + '.new';
    try {
      fs.writeFileSync(staging, code + '\n', { mode: 0o600, flag: 'wx' });
      fs.renameSync(staging, this.pairingPath);
    } finally {
      fs.rmSync(staging, { force: true });
    }
    this.code = code;
    this.codeExpiresAt = Date.now() + PAIR_LIFETIME;
    clearTimeout(this.renew);
    this.renew = setTimeout(() => this.renewCode(), PAIR_LIFETIME).unref();
  }

  private renewCode() {
    try {
      this.rotateCode();
    } catch {
      // A temporary OS file lock must not kill the server or extend a code's lifetime.
      this.renew = setTimeout(() => this.renewCode(), 5_000).unref();
    }
  }

  private pair(candidate: string, host: string): string | undefined {
    const bytes = Buffer.from(candidate);
    if (Date.now() >= this.codeExpiresAt || bytes.length !== this.code.length ||
        !timingSafeEqual(bytes, Buffer.from(this.code))) return;
    this.rotateCode();
    const token = randomBytes(32).toString('base64url');
    this.sessions.set(token, { host, expiresAt: Date.now() + SESSION_LIFETIME });
    return token;
  }

  private sameOrigin(host: string, origin: string | undefined, readOnly = false) {
    // Same-origin GET/HEAD commonly omit Origin. Writes and upgrades never may.
    return this.hosts.has(host) && (origin === `http://${host}` || (readOnly && origin === undefined));
  }

  private prune() {
    const now = Date.now();
    for (const [key, session] of this.sessions) if (session.expiresAt <= now) this.sessions.delete(key);
    for (const [key, ticket] of this.tickets) if (ticket.expiresAt <= now) this.tickets.delete(key);
  }

  mount(app: Hono) {
    app.use('*', async (c, next) => {
      if (!this.hosts.has(c.req.header('host') ?? '')) return c.body(null, 403);
      c.header('X-Content-Type-Options', 'nosniff');
      c.header('Content-Security-Policy', "frame-ancestors 'self'");
      c.header('Referrer-Policy', 'same-origin');
      await next();
    });

    app.use('/api/*', async (c, next) => {
      c.header('Cache-Control', 'private, no-store');
      const host = c.req.header('host') ?? '';
      const site = c.req.header('sec-fetch-site');
      const readOnly = c.req.method === 'GET' || c.req.method === 'HEAD';
      if (!this.sameOrigin(host, c.req.header('origin'), readOnly) ||
          (site !== undefined && site !== 'same-origin')) {
        return c.json({ error: 'Local origin required' }, 403);
      }

      // Only the exchange is public; no application route runs before auth.
      if (c.req.method === 'POST' && c.req.path === '/api/session') {
        this.prune();
        const token = this.pair(c.req.header('x-orkeva-pair') ?? '', host);
        if (!token) return c.json({ error: 'Read the current local pairing code' }, 401);
        return c.json({ token });
      }

      const bearer = /^Bearer ([\w-]+)$/.exec(c.req.header('authorization') ?? '')?.[1];
      const session = bearer && this.sessions.get(bearer);
      if (!session || session.host !== host || session.expiresAt <= Date.now()) {
        return c.json({ error: 'Pair with the local Orkeva server' }, 401);
      }
      if (c.req.method === 'GET' && c.req.path === '/api/session') return c.json({ ok: true });
      if (c.req.method === 'POST' && c.req.path === '/api/session/ws-ticket') {
        this.prune();
        if (this.tickets.size >= 256) return c.json({ error: 'Try again shortly' }, 429);
        const ticket = randomBytes(32).toString('base64url');
        this.tickets.set(ticket, {
          session,
          expiresAt: Math.min(session.expiresAt, Date.now() + TICKET_LIFETIME),
        });
        return c.json({ ticket });
      }
      await next();
    });
  }

  upgrade(wss: WebSocketServer, req: IncomingMessage, socket: Duplex, head: Buffer) {
    const host = req.headers.host ?? '';
    const protocols = req.headers['sec-websocket-protocol']?.split(',').map((p) => p.trim());
    const key = protocols?.[1];
    const ticket = key && this.tickets.get(key);
    if (req.method !== 'GET' || req.url !== '/ws' || !this.sameOrigin(host, req.headers.origin) ||
        protocols?.length !== 2 || protocols[0] !== 'orkeva.v1' ||
        !key || !ticket || ticket.session.host !== host || ticket.expiresAt <= Date.now()) {
      socket.destroy();
      return;
    }
    this.tickets.delete(key);
    wss.handleUpgrade(req, socket, head, (ws) => {
      const expiry = setTimeout(() => ws.terminate(), ticket.session.expiresAt - Date.now()).unref();
      ws.once('close', () => clearTimeout(expiry));
      wss.emit('connection', ws, req);
    });
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.renew);
    this.code = '';
    this.codeExpiresAt = 0;
    this.sessions.clear();
    this.tickets.clear();
    fs.rmSync(this.directory, { force: true, recursive: true });
  }
}
