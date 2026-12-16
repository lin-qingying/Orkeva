import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ToolDefinition, ToolRegistry } from '@orkeva/core';
import type { McpServerConfig } from '@orkeva/shared';
import { z } from 'zod';
import { logger } from '../logging/logger.js';

const RPC_TIMEOUT_MS = 12_000;

export interface McpServerRuntimeStatus {
  id: string;
  name: string;
  enabled: boolean;
  status: 'connected' | 'connecting' | 'disconnected' | 'error';
  toolCount: number;
  tools: string[];
  error?: string;
}

interface PendingRpc {
  resolve: (result: unknown) => void;
  reject: (err: Error) => void;
  timer: NodeJS.Timeout;
}

interface McpToolRemoteDef {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

/**
 * Lightweight stdio JSON-RPC 2.0 MCP Client for a single configured server.
 */
class StdioMcpConnection {
  private child: ChildProcessWithoutNullStreams | null = null;
  private buffer = '';
  private nextId = 1;
  private readonly pending = new Map<number, PendingRpc>();
  public status: McpServerRuntimeStatus['status'] = 'disconnected';
  public error?: string;

  constructor(
    public readonly config: McpServerConfig,
    private readonly onUnavailable: () => void,
  ) {}

  public async connect(): Promise<McpToolRemoteDef[]> {
    this.status = 'connecting';
    this.error = undefined;

    const { bin, args } = parseCommandLine(this.config.command, this.config.args);
    if (!bin) {
      const error = new Error('Empty MCP server command');
      this.fail(error);
      throw error;
    }

    const isWin = process.platform === 'win32';
    let child: ChildProcessWithoutNullStreams;
    try {
      child = spawn(bin, args, {
        env: { ...process.env, ...this.config.env },
        windowsHide: true,
        shell: isWin && /\.(cmd|bat)$|^npx$|^node$|^uvx$|^python$/i.test(bin),
      });
    } catch (err) {
      this.fail(err);
      throw err;
    }
    this.child = child;

    let stderrBuf = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-600);
    });

    // Decode per stream so a chunk boundary cannot change bytes in an opaque cursor.
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (this.child !== child) return;
      this.buffer += chunk;
      this.drainBuffer();
    });

    const onError = (err: Error) => {
      if (this.child === child) this.fail(err);
    };
    child.on('error', onError);
    child.stdin.on('error', onError);
    child.on('exit', (code) => {
      if (this.child !== child) return;
      this.child = null;
      this.fail(new Error(stderrBuf.trim() || `Process exited with code ${code ?? 'unknown'}`));
    });

    try {
      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'Orkeva', version: '0.1.0' },
      });
      this.notify('notifications/initialized', {});

      const tools = await this.discoverTools(child);
      if (this.child !== child) throw new Error(this.error || 'MCP server disconnected during discovery');
      this.status = 'connected';
      return tools;
    } catch (err) {
      if (this.child === child) this.fail(err);
      throw err;
    }
  }

  private async discoverTools(child: ChildProcessWithoutNullStreams): Promise<McpToolRemoteDef[]> {
    // Keep the previous single-request timeout for the whole tool discovery,
    // even if a server keeps returning distinct cursors.
    const deadline = performance.now() + RPC_TIMEOUT_MS;
    const timedOut = () => new Error('MCP tools/list discovery timed out');
    const seen = new Set<string>();
    const tools: McpToolRemoteDef[] = [];
    let cursor: string | undefined;
    for (;;) {
      const remaining = Math.ceil(deadline - performance.now());
      if (remaining <= 0) throw timedOut();

      let result: unknown;
      try {
        result = await this.request('tools/list', cursor === undefined ? {} : { cursor }, remaining);
      } catch (err) {
        if (cursor === undefined || this.child !== child) throw err;
        if (performance.now() >= deadline) throw timedOut();
        // A server's continuation error may echo the opaque cursor.
        throw new Error('MCP tools/list continuation failed');
      }
      if (this.child !== child) throw new Error(this.error || 'MCP server disconnected during discovery');
      if (performance.now() >= deadline) throw timedOut();

      const page = result as { tools?: unknown; nextCursor?: unknown } | undefined;
      if (!Array.isArray(page?.tools)) throw new Error('MCP tools/list returned an invalid page');
      for (const tool of page.tools as unknown[]) {
        if (
          tool === null || typeof tool !== 'object' || !('name' in tool) ||
          typeof tool.name !== 'string' || !tool.name.trim()
        ) {
          throw new Error('MCP tools/list returned an invalid tool descriptor');
        }
        tools.push(tool as McpToolRemoteDef);
      }
      const next = page.nextCursor;
      if (next === undefined) return tools;
      if (typeof next !== 'string') throw new Error('MCP tools/list returned an invalid cursor');
      if (seen.has(next)) throw new Error('MCP tools/list returned a repeated cursor');
      seen.add(next);
      cursor = next;
    }
  }

  private fail(err: unknown): void {
    this.status = 'error';
    this.error = err instanceof Error ? err.message : String(err);
    this.disconnect();
    this.onUnavailable();
  }

  public async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.child || this.status !== 'connected') {
      throw new Error(`MCP server "${this.config.name}" is not connected`);
    }
    return this.request('tools/call', { name, arguments: args }, 30_000);
  }

  public disconnect(): void {
    const child = this.child;
    this.child = null;
    this.rejectAll(new Error(this.error ?? 'Disconnected'));
    if (child) {
      const pid = child.pid;
      try {
        if (process.platform === 'win32' && pid) {
          execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
        } else {
          child.kill();
        }
      } catch {
        // ignore
      }
    }
    if (this.status !== 'error') {
      this.status = 'disconnected';
    }
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.child?.stdin.writable) return;
    const frame = JSON.stringify({ jsonrpc: '2.0', method, params });
    this.child.stdin.write(`${frame}\n`);
  }

  private request(method: string, params: Record<string, unknown>, timeoutMs = RPC_TIMEOUT_MS): Promise<unknown> {
    return new Promise((resolve, reject) => {
      if (!this.child?.stdin.writable) {
        reject(new Error('MCP server stdin is not writable'));
        return;
      }
      const id = this.nextId++;
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`MCP RPC "${method}" timed out after ${timeoutMs}ms`));
      }, timeoutMs);

      this.pending.set(id, { resolve, reject, timer });
      const frame = JSON.stringify({ jsonrpc: '2.0', id, method, params });
      this.child.stdin.write(`${frame}\n`);
    });
  }

  private drainBuffer(): void {
    let idx = this.buffer.indexOf('\n');
    while (idx >= 0) {
      const line = this.buffer.slice(0, idx).trim();
      this.buffer = this.buffer.slice(idx + 1);
      if (line.startsWith('{')) {
        try {
          const msg = JSON.parse(line) as {
            id?: number;
            result?: unknown;
            error?: { message?: string; code?: number };
          };
          if (typeof msg.id === 'number') {
            const pending = this.pending.get(msg.id);
            if (pending) {
              clearTimeout(pending.timer);
              this.pending.delete(msg.id);
              if (msg.error) {
                pending.reject(new Error(msg.error.message || `RPC error ${msg.error.code ?? ''}`));
              } else {
                pending.resolve(msg.result);
              }
            }
          }
        } catch {
          // ignore non-JSON stdout banner lines
        }
      }
      idx = this.buffer.indexOf('\n');
    }
  }

  private rejectAll(err: Error): void {
    for (const [, p] of this.pending) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.pending.clear();
  }
}

function parseCommandLine(command: string, extraArgs: string[]): { bin: string; args: string[] } {
  const trimmed = command.trim();
  if (!trimmed) return { bin: '', args: [] };
  if (extraArgs.length > 0) return { bin: trimmed, args: extraArgs };
  // Split shell-like command string respecting quotes
  const tokens: string[] = [];
  let cur = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (quote) {
      if (ch === quote) quote = null;
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) {
        tokens.push(cur);
        cur = '';
      }
    } else {
      cur += ch;
    }
  }
  if (cur) tokens.push(cur);
  return { bin: tokens[0] ?? '', args: tokens.slice(1) };
}

function safeToolSlug(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 28);
}

interface ManagedMcpServer {
  connection: StdioMcpConnection;
  registeredTools: Map<string, { remoteName: string; definition: ToolDefinition }>;
  ready?: Promise<void>;
}

function mcpToolError(result: unknown): string | undefined {
  if (typeof result !== 'object' || result === null || !('isError' in result) || result.isError !== true) {
    return;
  }
  const content: unknown[] = 'content' in result && Array.isArray(result.content) ? result.content : [];
  const text = content.find((part): part is { type: 'text'; text: string } =>
    typeof part === 'object' && part !== null && 'type' in part && part.type === 'text' &&
    'text' in part && typeof part.text === 'string' && !!part.text.trim(),
  );
  return text?.text.trim().slice(0, 240) || 'MCP tool reported a failure';
}

/**
 * Manages live external MCP servers configured in AppSettings and dynamically
 * mounts their discovered tools into Orkeva's unified ToolRegistry.
 */
export class McpManager {
  private readonly connections = new Map<string, ManagedMcpServer>();
  private configs: McpServerConfig[] = [];

  constructor(private readonly toolRegistry: ToolRegistry) {}

  public async syncWithSettings(servers: McpServerConfig[]): Promise<McpServerRuntimeStatus[]> {
    this.configs = servers;
    for (const [id, active] of this.connections) {
      const { config, status } = active.connection;
      const nextCfg = servers.find((s) => s.id === id);
      const configChanged =
        !nextCfg?.enabled ||
        nextCfg.name !== config.name ||
        nextCfg.command !== config.command ||
        JSON.stringify(nextCfg.args) !== JSON.stringify(config.args) ||
        JSON.stringify(nextCfg.env) !== JSON.stringify(config.env);

      if (configChanged || status === 'error' || status === 'disconnected') {
        this.detach(id, active);
      }
    }

    const pending: Promise<void>[] = [];
    for (const srv of servers) {
      if (!srv.enabled) continue;
      let active = this.connections.get(srv.id);
      if (!active) {
        const connection = new StdioMcpConnection(srv, () => {
          const current = this.connections.get(srv.id);
          if (current?.connection === connection) this.unmountTools(current);
        });
        active = { connection, registeredTools: new Map() };
        this.connections.set(srv.id, active);
        active.ready = this.connect(active);
      }
      if (active.ready) pending.push(active.ready);
    }

    await Promise.all(pending);
    return this.getStatuses();
  }

  private async connect(active: ManagedMcpServer): Promise<void> {
    const { connection } = active;
    const srv = connection.config;
    try {
      const remoteTools = await connection.connect();
      if (this.connections.get(srv.id) !== active || connection.status !== 'connected') return;
      this.mountTools(active, remoteTools);
      logger.info('mcp', `Connected MCP server "${srv.name}"`, {
        serverId: srv.id,
        toolCount: active.registeredTools.size,
      });
    } catch (err) {
      if (this.connections.get(srv.id) !== active) return;
      logger.warn('mcp', `Failed to connect MCP server "${srv.name}"`, {
        serverId: srv.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private mountTools(active: ManagedMcpServer, remoteTools: McpToolRemoteDef[]): void {
    const { connection } = active;
    const srv = connection.config;
    for (const rt of remoteTools) {
      if (!rt || typeof rt.name !== 'string' || !rt.name) continue;
      const fullName = `mcp_${safeToolSlug(srv.name)}_${safeToolSlug(rt.name)}`;
      // Keep legacy tool names without overwriting another connection's registration.
      if (this.toolRegistry.get(fullName)) continue;
      const label = `[MCP:${srv.name}] ${rt.description || rt.name}`;
      this.toolRegistry.register({
        name: fullName,
        category: 'mcp',
        permission: 'execute',
        source: 'mcp',
        serverName: srv.name,
        description: label,
        descriptionZh: label,
        inputSchema: z.record(z.string(), z.unknown()).default({}),
        rawJsonSchema:
          rt.inputSchema && typeof rt.inputSchema === 'object'
            ? rt.inputSchema
            : { type: 'object', properties: {} },
        summarizeArgs: (a) => {
          const keys = Object.keys(a ?? {});
          return keys.length > 0 ? `${rt.name}(${keys.slice(0, 3).join(', ')})` : rt.name;
        },
        execute: async (input) => {
          const res = await connection.callTool(rt.name, input);
          const error = mcpToolError(res);
          if (error) return { ok: false, error, data: res, preview: error.slice(0, 120) };
          const previewStr = (typeof res === 'string' ? res : JSON.stringify(res)).slice(0, 120);
          return { data: res, preview: previewStr || `MCP ${rt.name} ok` };
        },
      });
      const definition = this.toolRegistry.get(fullName);
      if (definition) active.registeredTools.set(fullName, { remoteName: rt.name, definition });
    }
  }

  private unmountTools(active: ManagedMcpServer): void {
    for (const [name, { definition }] of active.registeredTools) {
      if (this.toolRegistry.get(name) === definition) this.toolRegistry.unregister(name);
    }
    active.registeredTools.clear();
  }

  private detach(id: string, active: ManagedMcpServer): void {
    this.connections.delete(id);
    this.unmountTools(active);
    active.connection.disconnect();
  }

  public getStatuses(): McpServerRuntimeStatus[] {
    return this.configs.map((cfg) => {
      const active = this.connections.get(cfg.id);
      if (!cfg.enabled || !active) {
        return {
          id: cfg.id,
          name: cfg.name,
          enabled: cfg.enabled,
          status: 'disconnected',
          toolCount: 0,
          tools: [],
        };
      }
      const tools = Array.from(active.registeredTools.values(), (tool) => tool.remoteName);
      return {
        id: cfg.id,
        name: cfg.name,
        enabled: cfg.enabled,
        status: active.connection.status,
        toolCount: tools.length,
        tools,
        error: active.connection.error,
      };
    });
  }

  public shutdown(): void {
    for (const [id, active] of this.connections) this.detach(id, active);
  }
}
