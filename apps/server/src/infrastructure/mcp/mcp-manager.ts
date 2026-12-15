import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ToolRegistry } from '@orkeva/core';
import type { McpServerConfig } from '@orkeva/shared';
import { z } from 'zod';
import { logger } from '../logging/logger.js';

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
  public remoteTools: McpToolRemoteDef[] = [];

  constructor(public readonly config: McpServerConfig) {}

  public async connect(): Promise<McpToolRemoteDef[]> {
    this.status = 'connecting';
    this.error = undefined;

    const { bin, args } = parseCommandLine(this.config.command, this.config.args);
    if (!bin) {
      this.status = 'error';
      this.error = 'Empty MCP server command';
      throw new Error(this.error);
    }

    const isWin = process.platform === 'win32';
    this.child = spawn(bin, args, {
      env: { ...process.env, ...this.config.env },
      windowsHide: true,
      shell: isWin && /\.(cmd|bat)$|^npx$|^node$|^uvx$|^python$/i.test(bin),
    });

    let stderrBuf = '';
    this.child.stderr.on('data', (chunk: Buffer) => {
      stderrBuf = (stderrBuf + chunk.toString('utf8')).slice(-600);
    });

    this.child.stdout.on('data', (chunk: Buffer) => {
      this.buffer += chunk.toString('utf8');
      this.drainBuffer();
    });

    this.child.on('error', (err) => {
      this.status = 'error';
      this.error = err.message;
      this.rejectAll(err);
    });

    this.child.on('exit', (code) => {
      if (this.status === 'connected' || this.status === 'connecting') {
        this.status = 'error';
        this.error = stderrBuf.trim() || `Process exited with code ${code ?? 'unknown'}`;
      }
      this.rejectAll(new Error(this.error || 'MCP server exited'));
      this.child = null;
    });

    try {
      await this.request('initialize', {
        protocolVersion: '2024-11-05',
        capabilities: {},
        clientInfo: { name: 'Orkeva', version: '0.1.0' },
      });
      this.notify('notifications/initialized', {});

      const listRes = (await this.request('tools/list', {})) as {
        tools?: McpToolRemoteDef[];
      };
      this.remoteTools = Array.isArray(listRes?.tools) ? listRes.tools : [];
      this.status = 'connected';
      return this.remoteTools;
    } catch (err) {
      this.status = 'error';
      this.error = err instanceof Error ? err.message : String(err);
      this.disconnect();
      throw err;
    }
  }

  public async callTool(name: string, args: Record<string, unknown>): Promise<unknown> {
    if (!this.child || this.status !== 'connected') {
      throw new Error(`MCP server "${this.config.name}" is not connected`);
    }
    return this.request('tools/call', { name, arguments: args }, 30_000);
  }

  public disconnect(): void {
    this.rejectAll(new Error('Disconnected'));
    if (this.child) {
      const pid = this.child.pid;
      try {
        if (process.platform === 'win32' && pid) {
          execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true }, () => {});
        } else {
          this.child.kill();
        }
      } catch {
        // ignore
      }
      this.child = null;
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

  private request(method: string, params: Record<string, unknown>, timeoutMs = 12_000): Promise<unknown> {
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

/**
 * Manages live external MCP servers configured in AppSettings and dynamically
 * mounts their discovered tools into Orkeva's unified ToolRegistry.
 */
export class McpManager {
  private readonly connections = new Map<string, StdioMcpConnection>();
  private configs: McpServerConfig[] = [];

  constructor(private readonly toolRegistry: ToolRegistry) {}

  public async syncWithSettings(servers: McpServerConfig[]): Promise<McpServerRuntimeStatus[]> {
    this.configs = servers;
    // Disconnect and remove stale servers & tools
    const desiredIds = new Set(servers.filter((s) => s.enabled).map((s) => s.id));
    for (const [id, conn] of Array.from(this.connections.entries())) {
      const nextCfg = servers.find((s) => s.id === id);
      const configChanged =
        !nextCfg ||
        !nextCfg.enabled ||
        nextCfg.name !== conn.config.name ||
        nextCfg.command !== conn.config.command ||
        JSON.stringify(nextCfg.args) !== JSON.stringify(conn.config.args) ||
        JSON.stringify(nextCfg.env) !== JSON.stringify(conn.config.env);

      if (!desiredIds.has(id) || configChanged) {
        this.toolRegistry.unregisterByPrefix(`mcp_${safeToolSlug(conn.config.name)}_`);
        conn.disconnect();
        this.connections.delete(id);
      }
    }

    // Connect newly enabled servers in parallel
    const toConnect = servers.filter((s) => s.enabled && !this.connections.has(s.id));
    await Promise.all(
      toConnect.map(async (srv) => {
        const conn = new StdioMcpConnection(srv);
        this.connections.set(srv.id, conn);
        try {
          const remoteTools = await conn.connect();
          const prefix = `mcp_${safeToolSlug(srv.name)}_`;
          this.toolRegistry.unregisterByPrefix(prefix);

          for (const rt of remoteTools) {
            const fullName = `${prefix}${safeToolSlug(rt.name)}`;
            this.toolRegistry.register({
              name: fullName,
              category: 'mcp',
              permission: 'execute',
              source: 'mcp',
              serverName: srv.name,
              description: `[MCP:${srv.name}] ${rt.description || rt.name}`,
              descriptionZh: `[MCP:${srv.name}] ${rt.description || rt.name}`,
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
                const res = await conn.callTool(rt.name, input);
                const previewStr =
                  typeof res === 'string'
                    ? res.slice(0, 120)
                    : JSON.stringify(res).slice(0, 120);
                return {
                  data: res,
                  preview: previewStr || `MCP ${rt.name} ok`,
                };
              },
            });
          }

          logger.info('mcp', `Connected MCP server "${srv.name}"`, {
            serverId: srv.id,
            toolCount: remoteTools.length,
          });
        } catch (err) {
          logger.warn('mcp', `Failed to connect MCP server "${srv.name}"`, {
            serverId: srv.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );

    return this.getStatuses();
  }

  public getStatuses(): McpServerRuntimeStatus[] {
    return this.configs.map((cfg) => {
      const conn = this.connections.get(cfg.id);
      if (!cfg.enabled || !conn) {
        return {
          id: cfg.id,
          name: cfg.name,
          enabled: cfg.enabled,
          status: 'disconnected',
          toolCount: 0,
          tools: [],
        };
      }
      return {
        id: cfg.id,
        name: cfg.name,
        enabled: cfg.enabled,
        status: conn.status,
        toolCount: conn.remoteTools.length,
        tools: conn.remoteTools.map((t) => t.name),
        error: conn.error,
      };
    });
  }

  public shutdown(): void {
    for (const conn of this.connections.values()) {
      conn.disconnect();
    }
    this.connections.clear();
  }
}
