import { execFile, execFileSync, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { EventBusPort } from '@orkeva/core';
import { BrowserObservationSchema, type BrowserObservationOwner } from '@orkeva/shared';
import type { NetworkSettings, ToolNodeConfig, ToolNodeSnapshot } from '@orkeva/shared';
import type { LocalAssetStore } from '../assets/asset-store.js';
import { logger } from '../logging/logger.js';
import { httpFailureDiagnostic, networkDiagnosticOrigin, networkErrorDiagnostic } from '../net/network-diagnostics.js';
import { outboundFetch } from '../net/outbound-fetch.js';
import { resolveWorkspacePath } from './path-guard.js';
import { isOrdinaryReadQuery, readBoundedPreview } from './sqlite-read-preview.js';

interface TerminalSession {
  sessionId: string;
  taskId: string;
  nodeId: string;
  child: ChildProcessWithoutNullStreams;
  logLines: string[];
  ports: Set<number>;
  status: 'running' | 'ok' | 'error';
  exitCode?: number;
  stoppedByUser?: boolean;
  persistTimer?: ReturnType<typeof setTimeout>;
}

const PORT_PATTERNS = [
  /(?:https?:\/\/)?(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{2,5})/gi,
  /listening\s+(?:on\s+)?(?:port\s+)?:?(\d{2,5})/gi,
];

function extractPorts(text: string): number[] {
  const found: number[] = [];
  for (const re of PORT_PATTERNS) {
    re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      const p = Number(m[1]);
      if (p >= 80 && p <= 65535) found.push(p);
    }
  }
  return found;
}

function killProcessTree(pid: number | undefined, sync = false): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    if (sync) {
      try {
        execFileSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          timeout: 3000,
          stdio: 'ignore',
        });
      } catch {
        // already exited
      }
    } else {
      execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
    }
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already exited
      }
    }
  }
}

/**
 * Manages persistent interactive terminal sessions attached to Live Terminal Tool Nodes.
 */
export class TerminalSessionManager {
  private readonly sessions = new Map<string, TerminalSession>();

  constructor(private readonly eventBus: EventBusPort) {}

  private sessionKey(taskId: string, nodeId: string): string {
    return JSON.stringify([taskId, nodeId]);
  }

  public start(params: {
    taskId: string;
    nodeId: string;
    repoPath: string;
    command?: string;
    cwd?: string;
    onSnapshotUpdate?: (snap: ToolNodeSnapshot) => void;
  }): ToolNodeSnapshot {
    const key = this.sessionKey(params.taskId, params.nodeId);
    // Stop any previous running process on this node cleanly
    this.stop(params.taskId, params.nodeId);

    const { absPath } = resolveWorkspacePath(params.repoPath, params.cwd || '.');
    const isWin = process.platform === 'win32';
    const cmd = params.command?.trim();
    const bin = isWin ? 'powershell.exe' : 'sh';
    const args = cmd
      ? isWin
        ? ['-NoProfile', '-Command', cmd]
        : ['-lc', cmd]
      : isWin
        ? ['-NoProfile', '-NoLogo', '-NoExit', '-Command', '-']
        : ['-i'];

    const child = spawn(bin, args, {
      cwd: absPath,
      windowsHide: true,
      detached: !isWin,
      env: { ...process.env, FORCE_COLOR: '0' },
    });

    // Prevent uncaught EPIPE crashes when writing to an exiting process
    child.stdin.on('error', () => {});

    const sessionId = `term_${crypto.randomUUID()}`;
    const session: TerminalSession = {
      sessionId,
      taskId: params.taskId,
      nodeId: params.nodeId,
      child,
      logLines: cmd ? [`$ ${cmd}`] : [`$ ${absPath}`],
      ports: new Set(),
      status: 'running',
      stoppedByUser: false,
    };
    this.sessions.set(key, session);

    const schedulePersist = (immediate = false) => {
      if (!params.onSnapshotUpdate) return;
      if (immediate) {
        if (session.persistTimer) {
          clearTimeout(session.persistTimer);
          session.persistTimer = undefined;
        }
        params.onSnapshotUpdate(this.buildSnapshot(session));
        return;
      }
      if (session.persistTimer) return;
      session.persistTimer = setTimeout(() => {
        session.persistTimer = undefined;
        if (this.sessions.get(key) === session) {
          params.onSnapshotUpdate?.(this.buildSnapshot(session));
        }
      }, 1200);
    };

    const pushChunk = (raw: string) => {
      if (this.sessions.get(key) !== session || session.stoppedByUser) return;
      const clean = raw.replace(/\r\n/g, '\n');
      const prevPortCount = session.ports.size;
      for (const p of extractPorts(clean)) session.ports.add(p);

      const newLines = clean.split('\n');
      for (const l of newLines) {
        if (l.length > 0) {
          session.logLines.push(l);
          if (session.logLines.length > 240) session.logLines.shift();
        }
      }

      const portsArr = Array.from(session.ports);
      this.eventBus.emit({
        type: 'terminal.output',
        taskId: session.taskId,
        nodeId: session.nodeId,
        sessionId: session.sessionId,
        timestamp: Date.now(),
        chunk: clean,
        status: session.status,
        ports: portsArr,
      });
      schedulePersist(session.ports.size !== prevPortCount);
    };

    child.stdout.on('data', (buf: Buffer) => pushChunk(buf.toString('utf8')));
    child.stderr.on('data', (buf: Buffer) => pushChunk(buf.toString('utf8')));

    child.on('close', (code) => {
      if (this.sessions.get(key) !== session) return;
      if (session.persistTimer) {
        clearTimeout(session.persistTimer);
        session.persistTimer = undefined;
      }
      if (session.stoppedByUser) {
        session.exitCode = 130;
        session.status = 'ok';
      } else {
        session.exitCode = code ?? 0;
        session.status = session.exitCode === 0 ? 'ok' : 'error';
      }
      const snap = this.buildSnapshot(session);
      this.eventBus.emit({
        type: 'terminal.output',
        taskId: session.taskId,
        nodeId: session.nodeId,
        sessionId: session.sessionId,
        timestamp: Date.now(),
        chunk: session.stoppedByUser
          ? `\n[process stopped by user]\n`
          : `\n[process exited with code ${session.exitCode}]\n`,
        status: session.status,
        exitCode: session.exitCode,
        ports: snap.ports,
      });
      params.onSnapshotUpdate?.(snap);
    });

    child.on('error', (err) => {
      if (this.sessions.get(key) !== session || session.stoppedByUser) return;
      session.status = 'error';
      session.logLines.push(`Error: ${err.message}`);
      schedulePersist(true);
    });

    const snap = this.buildSnapshot(session);
    params.onSnapshotUpdate?.(snap);
    logger.info('terminal', 'Started live terminal tool session', {
      nodeId: params.nodeId,
      command: cmd || '(interactive shell)',
    });
    return snap;
  }

  public sendInput(taskId: string, nodeId: string, sessionId: string, data: string): boolean {
    const s = this.sessions.get(this.sessionKey(taskId, nodeId));
    // Do not await or re-resolve the task/node between checking the live
    // identity and writing. A restart must never inherit a stale input.
    if (!sessionId || !s || s.sessionId !== sessionId || s.status !== 'running' ||
        s.stoppedByUser || !s.child.stdin.writable) return false;
    const eol = process.platform === 'win32' ? '\r\n' : '\n';
    try {
      s.child.stdin.write(data.endsWith('\n') ? data : `${data}${eol}`);
      return true;
    } catch {
      return false;
    }
  }

  public stop(taskId: string, nodeId: string, sync = false): ToolNodeSnapshot | null {
    const key = this.sessionKey(taskId, nodeId);
    const s = this.sessions.get(key);
    if (!s) return null;
    if (s.persistTimer) {
      clearTimeout(s.persistTimer);
      s.persistTimer = undefined;
    }
    if (s.status === 'running') {
      s.stoppedByUser = true;
      killProcessTree(s.child.pid, sync);
      s.status = 'ok';
      s.exitCode = 130;
    }
    return this.buildSnapshot(s);
  }

  public stopByTask(taskId: string): void {
    for (const [key, s] of this.sessions) {
      if (s.taskId === taskId) {
        this.stop(s.taskId, s.nodeId);
        this.sessions.delete(key);
      }
    }
  }

  public getSnapshot(taskId: string, nodeId: string): ToolNodeSnapshot | null {
    const s = this.sessions.get(this.sessionKey(taskId, nodeId));
    return s ? this.buildSnapshot(s) : null;
  }

  public shutdownAll(): void {
    for (const s of this.sessions.values()) {
      this.stop(s.taskId, s.nodeId, true);
    }
    this.sessions.clear();
  }

  private buildSnapshot(s: TerminalSession): ToolNodeSnapshot {
    return {
      status: s.status,
      sessionId: s.sessionId,
      exitCode: s.exitCode,
      ports: Array.from(s.ports),
      logTail: s.logLines.slice(-80),
      consoleErrors: [],
      networkErrors: [],
      updatedAt: Date.now(),
    };
  }
}

/**
 * Executes a live `http_client` Tool Node request through Orkeva's global outbound proxy.
 */
export async function executeHttpClientToolNode(
  config: ToolNodeConfig,
  network: NetworkSettings,
): Promise<ToolNodeSnapshot> {
  const url = config.url?.trim();
  if (!url) {
    return { status: 'error', ports: [], logTail: [], consoleErrors: [], networkErrors: [], error: 'Missing URL' };
  }
  const method = config.method ?? 'GET';
  const t0 = Date.now();
  try {
    const { response, clearGuard } = await outboundFetch(
      url,
      {
        method,
        headers: config.headers,
        body: method !== 'GET' && method !== 'HEAD' ? config.body : undefined,
      },
      { globalNetwork: network, timeoutMs: 20_000, keepGuardForBody: true },
    );
    const error = response.ok ? undefined : httpFailureDiagnostic(response);
    let raw = '';
    try {
      if (!error && method !== 'HEAD') raw = await response.text();
    } finally {
      clearGuard();
    }
    const latencyMs = Date.now() - t0;
    let pretty = raw;
    try {
      pretty = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      // non-JSON text
    }
    // Preserve explicitly requested successful HTTP debugging in the local UI.
    const responseHeaders: Record<string, string> = {};
    if (!error) response.headers.forEach((v, k) => { responseHeaders[k] = v; });
    return {
      status: response.ok ? 'ok' : 'error',
      httpStatus: response.status,
      latencyMs,
      responseHeaders,
      responsePreview: error ? undefined : pretty.slice(0, 20_000),
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: error ? [error] : [],
      error,
      updatedAt: Date.now(),
    };
  } catch (err) {
    const error = networkErrorDiagnostic(err);
    return {
      status: 'error',
      latencyMs: Date.now() - t0,
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: [error],
      error,
      updatedAt: Date.now(),
    };
  }
}

/**
 * Executes live SQLite schema inspection and SQL queries using Node 22 native `node:sqlite`.
 */
export function executeDatabaseToolNode(
  config: ToolNodeConfig,
  repoPath: string,
  defaultDbPath: string,
): ToolNodeSnapshot {
  let db: DatabaseSync | null = null;
  try {
    const rawDb = config.dbPath?.trim();
    const isInternalDb = !rawDb;
    const absDb = rawDb ? resolveWorkspacePath(repoPath, rawDb).absPath : defaultDbPath;

    if (!fs.existsSync(absDb)) {
      return {
        status: 'error',
        ports: [],
        logTail: [],
        consoleErrors: [],
        networkErrors: [],
        error: `数据库文件不存在：${absDb}`,
        updatedAt: Date.now(),
      };
    }

    // Never allow mutating Orkeva's own internal database via a Database Tool Node
    db = new DatabaseSync(absDb, { readOnly: isInternalDb });
    db.exec('PRAGMA busy_timeout = 3000;');
    const tableRows = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all() as unknown as Array<{ name: string }>;

    const tables = tableRows.map((tr) => {
      const cols = db!
        .prepare(`PRAGMA table_info("${tr.name.replace(/"/g, '""')}")`)
        .all() as unknown as Array<{ name: string }>;
      return { name: tr.name, columns: cols.map((c) => c.name) };
    });

    const sql = config.sql?.trim();
    if (!sql) {
      return {
        status: 'ok',
        tables,
        ports: [],
        logTail: [],
        consoleErrors: [],
        networkErrors: [],
        updatedAt: Date.now(),
      };
    }

    const stmt = db.prepare(sql);
    if (isOrdinaryReadQuery(stmt)) {
      return {
        status: 'ok',
        tables,
        ...readBoundedPreview(stmt),
        ports: [],
        logTail: [],
        consoleErrors: [],
        networkErrors: [],
        updatedAt: Date.now(),
      };
    }

    // Preserve the existing behavior of statements outside the bounded SELECT/VALUES subset.
    const hasWriteKeyword =
      /\b(INSERT|UPDATE|DELETE|DROP|ALTER|CREATE|REPLACE|VACUUM|ATTACH|DETACH)\b/i.test(sql);
    const isReadQuery = /^\s*(SELECT|PRAGMA|EXPLAIN|WITH)\b/i.test(sql) && !hasWriteKeyword;
    if (isReadQuery) {
      const records = stmt.all() as unknown as Array<Record<string, unknown>>;
      let columns: string[] = [];
      if (records.length > 0) {
        columns = Object.keys(records[0]!);
      } else if (typeof (stmt as unknown as { columns?: () => Array<{ name: string }> }).columns === 'function') {
        columns = (stmt as unknown as { columns: () => Array<{ name: string }> })
          .columns()
          .map((c) => c.name);
      }
      const rows = records.slice(0, 200).map((r) => columns.map((c) => r[c]));
      return {
        status: 'ok',
        tables,
        columns,
        rows,
        rowCount: records.length,
        ports: [],
        logTail: [],
        consoleErrors: [],
        networkErrors: [],
        updatedAt: Date.now(),
      };
    } else {
      const info = stmt.run();
      return {
        status: 'ok',
        tables,
        columns: ['changes', 'lastInsertRowid'],
        rows: [[Number(info.changes), Number(info.lastInsertRowid)]],
        rowCount: 1,
        ports: [],
        logTail: [],
        consoleErrors: [],
        networkErrors: [],
        updatedAt: Date.now(),
      };
    }
  } catch (err) {
    return {
      status: 'error',
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: [],
      error: err instanceof Error ? err.message : String(err),
      updatedAt: Date.now(),
    };
  } finally {
    try {
      db?.close();
    } catch {
      // ignore
    }
  }
}

function detectHeadlessChromiumBinary(): string | null {
  const candidates =
    process.platform === 'win32'
      ? [
          'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
          'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
          'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
        ]
      : process.platform === 'darwin'
        ? [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
          ]
        : ['/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome', '/usr/bin/microsoft-edge'];
  for (const bin of candidates) {
    if (fs.existsSync(bin)) return bin;
  }
  return null;
}

function getFreeLocalPort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      const port = typeof addr === 'object' && addr ? addr.port : 0;
      srv.close(() => resolve(port));
    });
  });
}

async function captureHeadlessBrowserProbe(params: {
  url: string;
  viewport: 'desktop' | 'tablet' | 'mobile';
  taskId: string;
  assetStore?: LocalAssetStore;
}): Promise<{
  pageTitle: string;
  documentOrigin?: string;
  httpStatus?: number;
  screenshotUrl?: string;
  consoleErrors: string[];
  networkErrors: string[];
} | null> {
  const bin = detectHeadlessChromiumBinary();
  if (!bin) return null;

  const port = await getFreeLocalPort().catch(() => 0);
  if (!port) return null;

  const vp =
    params.viewport === 'mobile'
      ? { width: 390, height: 844, mobile: true }
      : params.viewport === 'tablet'
        ? { width: 768, height: 1024, mobile: false }
        : { width: 1280, height: 800, mobile: false };

  const tmpProfile = path.join(os.tmpdir(), `orkeva-browser-${crypto.randomUUID().slice(0, 8)}`);
  const proc = spawn(
    bin,
    [
      '--headless=new',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${tmpProfile}`,
      `--window-size=${vp.width},${vp.height}`,
      'about:blank',
    ],
    { stdio: 'ignore', windowsHide: true },
  );

  let ws: WebSocket | null = null;
  try {
    let wsUrl: string | null = null;
    for (let i = 0; i < 25; i++) {
      try {
        const res = await fetch(`http://127.0.0.1:${port}/json/list`);
        const targets = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
        const page = targets.find((t) => t.type === 'page' && t.webSocketDebuggerUrl);
        if (page?.webSocketDebuggerUrl) {
          wsUrl = page.webSocketDebuggerUrl;
          break;
        }
      } catch {
        // wait for DevTools port
      }
      await new Promise((r) => setTimeout(r, 140));
    }
    if (!wsUrl) return null;

    ws = new WebSocket(wsUrl);
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('CDP socket timeout')), 3000);
      ws!.addEventListener('open', () => {
        clearTimeout(timer);
        resolve();
      }, { once: true });
      ws!.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new Error('CDP socket error'));
      }, { once: true });
    });

    const consoleErrors: string[] = [];
    const networkErrors: string[] = [];
    // The first Document response can belong to a prior navigation or child frame.
    const documentStatus = new Map<string, number>();
    let idSeq = 1;
    const pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void }>();

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as {
          id?: number;
          method?: string;
          params?: Record<string, unknown>;
          result?: unknown;
          error?: { message?: string };
        };
        if (msg.method === 'Runtime.exceptionThrown') {
          // Keep the console detail for the local UI; it is not included in model context.
          const det = msg.params?.exceptionDetails as { text?: string; exception?: { description?: string } } | undefined;
          consoleErrors.push((det?.exception?.description || det?.text || 'Uncaught exception').slice(0, 240));
        } else if (msg.method === 'Runtime.consoleAPICalled' && msg.params?.type === 'error') {
          const args = (msg.params.args as Array<{ value?: unknown; description?: string }>) ?? [];
          const txt = args.map((a) => String(a.value ?? a.description ?? '')).join(' ').trim();
          if (txt) consoleErrors.push(txt.slice(0, 240));
        } else if (msg.method === 'Network.responseReceived') {
          const resp = msg.params?.response as { url?: string; status?: number } | undefined;
          if (resp?.status) {
            if (msg.params?.type === 'Document' && typeof msg.params.frameId === 'string' && typeof msg.params.loaderId === 'string') {
              documentStatus.set(JSON.stringify([msg.params.frameId, msg.params.loaderId]), resp.status);
            }
            if (resp.status >= 400) {
              networkErrors.push(`HTTP ${resp.status} ${networkDiagnosticOrigin(resp.url ?? '')}`.trim().slice(0, 240));
            }
          }
        } else if (msg.method === 'Network.loadingFailed') {
          networkErrors.push('Browser network load failed');
        }
        if (msg.id && pending.has(msg.id)) {
          const p = pending.get(msg.id)!;
          pending.delete(msg.id);
          if (msg.error) p.reject(new Error('CDP error'));
          else p.resolve(msg.result);
        }
      } catch {
        // ignore malformed CDP packet
      }
    });

    const send = (method: string, p: Record<string, unknown> = {}) =>
      new Promise<Record<string, unknown>>((resolve, reject) => {
        const id = idSeq++;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`CDP ${method} timeout`));
        }, 7000);
        pending.set(id, {
          resolve: (v) => {
            clearTimeout(timer);
            resolve((v as Record<string, unknown>) ?? {});
          },
          reject: (e) => {
            clearTimeout(timer);
            reject(e);
          },
        });
        ws!.send(JSON.stringify({ id, method, params: p }));
      });

    await send('Page.enable');
    await send('Runtime.enable');
    await send('Network.enable');
    await send('Emulation.setDeviceMetricsOverride', {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 1,
      mobile: vp.mobile,
    });
    await send('Page.navigate', { url: params.url });
    await new Promise((r) => setTimeout(r, 1500));

    const tree = await send('Page.getFrameTree').catch(() => null);
    const frame = (tree?.frameTree as { frame?: { url?: string; id?: string; loaderId?: string } } | undefined)?.frame;
    const mainStatus = frame ? documentStatus.get(JSON.stringify([frame.id, frame.loaderId])) : undefined;
    const documentOrigin = frame?.url ? networkDiagnosticOrigin(frame.url) : undefined;
    const titleRes: Record<string, unknown> = await send('Runtime.evaluate', {
      expression: 'document.title',
      returnByValue: true,
    }).catch(() => ({} as Record<string, unknown>));
    const evalTitle = ((titleRes.result as { value?: string } | undefined)?.value ?? '').trim();

    let screenshotUrl: string | undefined;
    if (params.assetStore) {
      const shot = await send('Page.captureScreenshot', { format: 'png' }).catch(() => null);
      const b64 = typeof shot?.data === 'string' ? shot.data : '';
      if (b64) {
        const saved = await params.assetStore.saveBuffer({
          taskId: params.taskId,
          buffer: Buffer.from(b64, 'base64'),
          mimeType: 'image/png',
          fileName: 'browser_snapshot.png',
        });
        screenshotUrl = saved.assetUrl;
      }
    }

    return {
      pageTitle: evalTitle || networkDiagnosticOrigin(params.url),
      documentOrigin,
      httpStatus: mainStatus,
      screenshotUrl,
      consoleErrors: consoleErrors.slice(0, 20),
      networkErrors: networkErrors.slice(0, 20),
    };
  } catch {
    return null;
  } finally {
    try {
      ws?.close();
    } catch {
      // ignore
    }
    killProcessTree(proc.pid, true);
    setTimeout(() => {
      fs.rmSync(tmpProfile, { recursive: true, force: true });
    }, 300);
  }
}

/**
 * Probes a URL for a Browser Tool Node (page title, HTTP status, real console/network errors,
 * and real headless screenshot when Chromium/Edge is available on the host).
 */
export async function probeBrowserToolNode(
  config: ToolNodeConfig,
  network: NetworkSettings,
  assetStore: LocalAssetStore | undefined,
  owner: BrowserObservationOwner,
): Promise<ToolNodeSnapshot> {
  const url = config.url?.trim();
  if (!url) {
    return { status: 'error', ports: [], logTail: [], consoleErrors: [], networkErrors: [], error: 'Missing URL' };
  }
  const t0 = Date.now();

  const observation = (documentOrigin?: string) => {
    const requestedOrigin = networkDiagnosticOrigin(url);
    const parsed = BrowserObservationSchema.safeParse({
      ...owner, id: crypto.randomUUID(), requestedOrigin,
      documentOrigin: documentOrigin?.startsWith('http') ? documentOrigin : undefined,
      viewport: config.viewport ?? 'desktop', capturedAt: Date.now(),
    });
    return parsed.success ? parsed.data : undefined;
  };
  // Attempt real headless Chromium/Edge visual capture + console/network diagnostics first
  const headless = await captureHeadlessBrowserProbe({
    url,
    viewport: config.viewport ?? 'desktop',
    taskId: owner.taskId,
    assetStore,
  });
  if (headless) {
    const ok =
      (headless.httpStatus === undefined || headless.httpStatus < 400) &&
      headless.consoleErrors.length === 0 && headless.networkErrors.length === 0;
    return {
      status: ok ? 'ok' : 'error',
      browserObservation: observation(headless.documentOrigin),
      httpStatus: headless.httpStatus,
      latencyMs: Date.now() - t0,
      pageTitle: headless.pageTitle,
      screenshotUrl: headless.screenshotUrl,
      ports: [],
      logTail: [],
      consoleErrors: headless.consoleErrors,
      networkErrors: headless.networkErrors,
      error:
        headless.httpStatus && headless.httpStatus >= 400
          ? `HTTP ${headless.httpStatus}`
          : headless.consoleErrors.length ? 'Browser console reported errors' : undefined,
      updatedAt: Date.now(),
    };
  }

  // Fallback lightweight HTTP probe when no local Chromium binary is available
  try {
    const { response, clearGuard } = await outboundFetch(
      url,
      { method: 'GET', headers: { Accept: 'text/html,application/xhtml+xml,*/*' } },
      { globalNetwork: network, timeoutMs: 12_000, keepGuardForBody: true },
    );
    const error = response.ok ? undefined : httpFailureDiagnostic(response);
    let html = '';
    try {
      if (!error) html = await response.text().catch(() => '');
    } finally {
      clearGuard();
    }
    const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(html);
    const safeUrl = networkDiagnosticOrigin(url);
    const pageTitle = titleMatch?.[1]?.trim() || safeUrl;

    return {
      status: response.ok ? 'ok' : 'error',
      httpStatus: response.status,
      latencyMs: Date.now() - t0,
      pageTitle,
      browserObservation: observation(networkDiagnosticOrigin(response.url)),
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: error ? [`${error} on ${safeUrl}`] : [],
      error,
      updatedAt: Date.now(),
    };
  } catch (err) {
    const error = networkErrorDiagnostic(err);
    return {
      status: 'error',
      latencyMs: Date.now() - t0,
      ports: [],
      logTail: [],
      consoleErrors: [],
      browserObservation: observation(),
      networkErrors: [error],
      error,
      updatedAt: Date.now(),
    };
  }
}
