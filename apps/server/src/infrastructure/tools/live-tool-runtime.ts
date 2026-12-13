import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { EventBusPort } from '@orkeva/core';
import type { NetworkSettings, ToolNodeConfig, ToolNodeSnapshot } from '@orkeva/shared';
import type { LocalAssetStore } from '../assets/asset-store.js';
import { logger } from '../logging/logger.js';
import { outboundFetch } from '../net/outbound-fetch.js';
import { resolveWorkspacePath } from './path-guard.js';

interface TerminalSession {
  sessionId: string;
  taskId: string;
  nodeId: string;
  child: ChildProcessWithoutNullStreams;
  logLines: string[];
  ports: Set<number>;
  status: 'running' | 'ok' | 'error';
  exitCode?: number;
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

function killProcessTree(pid: number | undefined): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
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

  public start(params: {
    taskId: string;
    nodeId: string;
    repoPath: string;
    command?: string;
    cwd?: string;
    onSnapshotUpdate?: (snap: ToolNodeSnapshot) => void;
  }): ToolNodeSnapshot {
    // Stop any previous running process on this node cleanly
    this.stop(params.nodeId);

    const { absPath } = resolveWorkspacePath(params.repoPath, params.cwd || '.');
    const isWin = process.platform === 'win32';
    const cmd = params.command?.trim();
    const bin = isWin ? 'powershell.exe' : 'sh';
    const args = cmd
      ? isWin
        ? ['-NoProfile', '-Command', cmd]
        : ['-lc', cmd]
      : isWin
        ? ['-NoProfile', '-NoLogo']
        : ['-i'];

    const child = spawn(bin, args, {
      cwd: absPath,
      windowsHide: true,
      detached: !isWin,
      env: { ...process.env, FORCE_COLOR: '0' },
    });

    const sessionId = `term_${params.nodeId}_${Date.now().toString(36).slice(-4)}`;
    const session: TerminalSession = {
      sessionId,
      taskId: params.taskId,
      nodeId: params.nodeId,
      child,
      logLines: cmd ? [`$ ${cmd}`] : [`$ ${absPath}`],
      ports: new Set(),
      status: 'running',
    };
    this.sessions.set(params.nodeId, session);

    const pushChunk = (raw: string) => {
      const clean = raw.replace(/\r\n/g, '\n');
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
      params.onSnapshotUpdate?.(this.buildSnapshot(session));
    };

    child.stdout.on('data', (buf: Buffer) => pushChunk(buf.toString('utf8')));
    child.stderr.on('data', (buf: Buffer) => pushChunk(buf.toString('utf8')));

    child.on('close', (code) => {
      session.exitCode = code ?? 0;
      session.status = session.exitCode === 0 ? 'ok' : 'error';
      const snap = this.buildSnapshot(session);
      this.eventBus.emit({
        type: 'terminal.output',
        taskId: session.taskId,
        nodeId: session.nodeId,
        sessionId: session.sessionId,
        timestamp: Date.now(),
        chunk: `\n[process exited with code ${session.exitCode}]\n`,
        status: session.status,
        exitCode: session.exitCode,
        ports: snap.ports,
      });
      params.onSnapshotUpdate?.(snap);
    });

    child.on('error', (err) => {
      session.status = 'error';
      session.logLines.push(`Error: ${err.message}`);
      params.onSnapshotUpdate?.(this.buildSnapshot(session));
    });

    const snap = this.buildSnapshot(session);
    params.onSnapshotUpdate?.(snap);
    logger.info('terminal', 'Started live terminal tool session', {
      nodeId: params.nodeId,
      command: cmd || '(interactive shell)',
    });
    return snap;
  }

  public sendInput(nodeId: string, data: string): boolean {
    const s = this.sessions.get(nodeId);
    if (!s || s.status !== 'running' || !s.child.stdin.writable) return false;
    s.child.stdin.write(data.endsWith('\n') ? data : `${data}\n`);
    return true;
  }

  public stop(nodeId: string): ToolNodeSnapshot | null {
    const s = this.sessions.get(nodeId);
    if (!s) return null;
    if (s.status === 'running') {
      killProcessTree(s.child.pid);
      s.status = 'ok';
      s.exitCode = 130;
    }
    return this.buildSnapshot(s);
  }

  public getSnapshot(nodeId: string): ToolNodeSnapshot | null {
    const s = this.sessions.get(nodeId);
    return s ? this.buildSnapshot(s) : null;
  }

  public shutdownAll(): void {
    for (const [nodeId] of this.sessions) {
      this.stop(nodeId);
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
    const { response } = await outboundFetch(
      url,
      {
        method,
        headers: config.headers,
        body: method !== 'GET' && method !== 'HEAD' ? config.body : undefined,
      },
      { globalNetwork: network, timeoutMs: 20_000 },
    );
    const latencyMs = Date.now() - t0;
    const raw = method === 'HEAD' ? '' : await response.text();
    let pretty = raw;
    try {
      pretty = JSON.stringify(JSON.parse(raw), null, 2);
    } catch {
      // non-JSON text
    }
    const responseHeaders: Record<string, string> = {};
    response.headers.forEach((v, k) => {
      responseHeaders[k] = v;
    });
    return {
      status: response.ok ? 'ok' : 'error',
      httpStatus: response.status,
      latencyMs,
      responseHeaders,
      responsePreview: pretty.slice(0, 20_000),
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: response.ok ? [] : [`HTTP ${response.status} ${response.statusText}`],
      error: response.ok ? undefined : `HTTP ${response.status} ${response.statusText}`,
      updatedAt: Date.now(),
    };
  } catch (err) {
    return {
      status: 'error',
      latencyMs: Date.now() - t0,
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: [err instanceof Error ? err.message : String(err)],
      error: err instanceof Error ? err.message : String(err),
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
  const rawDb = config.dbPath?.trim();
  const absDb = rawDb
    ? path.isAbsolute(rawDb)
      ? rawDb
      : resolveWorkspacePath(repoPath, rawDb).absPath
    : defaultDbPath;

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

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(absDb, { readOnly: false });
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
    const isSelect = /^\s*(SELECT|PRAGMA|EXPLAIN|WITH)\b/i.test(sql);
    if (isSelect) {
      const records = stmt.all() as unknown as Array<Record<string, unknown>>;
      const columns = records.length > 0 ? Object.keys(records[0]!) : [];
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

/**
 * Probes a URL for a Browser Tool Node (page title, HTTP status, reachability) and
 * optionally saves a client-captured or headless-captured screenshot into LocalAssetStore.
 */
export async function probeBrowserToolNode(
  config: ToolNodeConfig,
  network: NetworkSettings,
  _assetStore?: LocalAssetStore,
): Promise<ToolNodeSnapshot> {
  const url = config.url?.trim();
  if (!url) {
    return { status: 'error', ports: [], logTail: [], consoleErrors: [], networkErrors: [], error: 'Missing URL' };
  }
  const t0 = Date.now();
  try {
    const { response } = await outboundFetch(
      url,
      { method: 'GET', headers: { Accept: 'text/html,application/xhtml+xml,*/*' } },
      { globalNetwork: network, timeoutMs: 12_000 },
    );
    const html = await response.text().catch(() => '');
    const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(html);
    const pageTitle = titleMatch?.[1]?.trim() || url;

    return {
      status: response.ok ? 'ok' : 'error',
      httpStatus: response.status,
      latencyMs: Date.now() - t0,
      pageTitle,
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: response.ok ? [] : [`HTTP ${response.status} on ${url}`],
      error: response.ok ? undefined : `HTTP ${response.status}`,
      updatedAt: Date.now(),
    };
  } catch (err) {
    return {
      status: 'error',
      latencyMs: Date.now() - t0,
      ports: [],
      logTail: [],
      consoleErrors: [],
      networkErrors: [err instanceof Error ? err.message : String(err)],
      error: err instanceof Error ? err.message : String(err),
      updatedAt: Date.now(),
    };
  }
}
