import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { spawn } from 'node:child_process';
import { ToolRegistry } from '@orkeva/core';
import { AppSettingsSchema, type McpServerConfig } from '@orkeva/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import { McpManager, type McpServerRuntimeStatus } from '../infrastructure/mcp/mcp-manager.js';
import { createToolRoutes } from '../routes/tools.js';
import type { ProjectService } from '../services/project-service.js';

vi.mock('node:child_process', () => ({ spawn: vi.fn(), execFile: vi.fn() }));

type RpcFrame = { id?: number; method: string; params: Record<string, unknown> };
class LocalMcpProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kill = vi.fn();
  readonly requests: RpcFrame[] = [];

  constructor(
    public tools = ['lookup'],
    public result: unknown = { content: [{ type: 'text', text: 'Available' }] },
    private hold: string[] = [],
  ) {
    super();
    this.stdin.on('data', (chunk: Buffer) => {
      const request = JSON.parse(chunk.toString('utf8')) as RpcFrame;
      this.requests.push(request);
      if (!request.id || this.hold.includes(request.method)) return;
      this.reply(request.method);
    });
  }

  reply(method: string): void {
    const id = [...this.requests].reverse().find((it) => it.method === method)?.id;
    if (!id) throw new Error('No matching request: ' + method);
    const result = method === 'tools/list'
      ? { tools: this.tools.map((name) => ({ name })) }
      : method === 'tools/call' ? this.result : {};
    this.stdout.write(JSON.stringify({ jsonrpc: '2.0', id, result }) + '\n');
  }
}

function child(process = new LocalMcpProcess()) {
  vi.mocked(spawn).mockReturnValueOnce(process as unknown as ReturnType<typeof spawn>);
  return process;
}

function server(id: string, name = id): McpServerConfig {
  return { id, name, enabled: true, command: 'local-mcp-fixture', args: [], env: {} };
}

const managers: McpManager[] = [];
function setup(...servers: McpServerConfig[]) {
  const registry = new ToolRegistry();
  const manager = new McpManager(registry);
  managers.push(manager);
  const settings = { getSettings: () => AppSettingsSchema.parse({ mcpServers: servers }) } as LocalSettingsStore;
  const routes = createToolRoutes(registry, {} as ProjectService, settings, manager);
  const reload = async () => {
    const response = await routes.request('/mcp/reload', { method: 'POST' });
    expect(response.status).toBe(200);
    return (await response.json() as { mcpServers: McpServerRuntimeStatus[] }).mcpServers;
  };
  return { manager, registry, reload };
}

afterEach(() => {
  for (const manager of managers.splice(0)) manager.shutdown();
  vi.resetAllMocks();
});

describe('local MCP recovery and outcomes', () => {
  it('reloads an unchanged server after startup fails, without restarting peers', async () => {
    const failed = child(new LocalMcpProcess(['lookup'], undefined, ['initialize']));
    const healthy = child();
    const { manager, registry, reload } = setup(server('catalog'), server('catalog_branch'));
    const loading = reload();
    // The fixture waits for the real reload route to start both processes.
    await vi.waitFor(() => expect(spawn).toHaveBeenCalledTimes(2));
    failed.emit('error', new Error('Local MCP test process unavailable'));
    expect(await loading).toMatchObject([
      { id: 'catalog', status: 'error', toolCount: 0, tools: [] },
      { id: 'catalog_branch', status: 'connected', toolCount: 1, tools: ['lookup'] },
    ]);
    const liveTool = registry.get('mcp_catalog_branch_lookup');
    expect(liveTool).toBeDefined();

    child();
    expect(await reload()).toMatchObject([
      { id: 'catalog', status: 'connected', toolCount: 1, tools: ['lookup'] },
      { id: 'catalog_branch', status: 'connected', toolCount: 1, tools: ['lookup'] },
    ]);
    expect(registry.get('mcp_catalog_branch_lookup')).toBe(liveTool);
    expect(registry.get('mcp_catalog_lookup')).toBeDefined();
    expect(healthy.kill).not.toHaveBeenCalled();

    await reload();
    expect(spawn).toHaveBeenCalledTimes(3);
    expect(manager.getStatuses().every((status) => status.status === 'connected')).toBe(true);
  });

  it('removes only a lost process’s registrations, aborts its pending call and rediscovers after exit', async () => {
    const lost = child(new LocalMcpProcess(['previous'], undefined, ['tools/call']));
    child(new LocalMcpProcess(['keep']));
    const { registry, reload, manager } = setup(server('catalog'), server('catalog_branch'));
    await reload();
    const peer = registry.get('mcp_catalog_branch_keep');
    expect(peer).toBeDefined();
    const pending = registry.execute('mcp_catalog_previous', {}, { repoPath: '.' });

    lost.emit('exit', 1);
    expect(await pending).toMatchObject({ ok: false });
    expect(manager.getStatuses()[0]).toMatchObject({ status: 'error', toolCount: 0, tools: [] });
    expect(registry.get('mcp_catalog_previous')).toBeUndefined();
    expect(registry.get('mcp_catalog_branch_keep')).toBe(peer);

    child(new LocalMcpProcess(['new']));
    const recovered = await reload();
    expect(recovered[0]).toMatchObject({ status: 'connected', toolCount: 1, tools: ['new'] });
    expect(await registry.execute('mcp_catalog_new', {}, { repoPath: '.' })).toMatchObject({ ok: true });
    expect(registry.get('mcp_catalog_previous')).toBeUndefined();
    expect(registry.get('mcp_catalog_branch_keep')).toBe(peer);
    expect(spawn).toHaveBeenCalledTimes(3);
  });

  it('marks a closed stdin as unavailable, then reconnects on reload', async () => {
    const first = child();
    const { registry, reload, manager } = setup(server('catalog'));
    await reload();

    first.stdin.emit('error', new Error('Local test pipe closed'));
    expect(manager.getStatuses()[0]).toMatchObject({ status: 'error', toolCount: 0 });
    expect(registry.get('mcp_catalog_lookup')).toBeUndefined();
    child();
    expect((await reload())[0]).toMatchObject({ status: 'connected', toolCount: 1 });
    expect(spawn).toHaveBeenCalledTimes(2);
  });

  it('keeps another server’s existing tool when displayed names normalize to the same registry name', async () => {
    child();
    const { registry, manager } = setup();
    const first = server('first', 'Clock');
    const second = server('second', 'clock');
    await manager.syncWithSettings([first]);
    const owned = registry.get('mcp_clock_lookup');
    expect(owned).toMatchObject({ serverName: 'Clock' });

    child();
    expect(await manager.syncWithSettings([first, second])).toMatchObject([
      { id: 'first', status: 'connected', toolCount: 1, tools: ['lookup'] },
      { id: 'second', status: 'connected', toolCount: 0, tools: [] },
    ]);
    expect(registry.get('mcp_clock_lookup')).toBe(owned);
    await manager.syncWithSettings([first, { ...second, enabled: false }]);
    expect(registry.get('mcp_clock_lookup')).toBe(owned);
    child();
    await manager.syncWithSettings([first, second]);
    await expect(manager.syncWithSettings([{ ...first, enabled: false }, second])).resolves.toMatchObject([
      { id: 'first', status: 'disconnected', toolCount: 0 },
      { id: 'second', status: 'connected', toolCount: 0 },
    ]);
    // A reload must not redirect an existing tool name to a different server.
    expect(registry.get('mcp_clock_lookup')).toBeUndefined();
  });

  it('waits for one dial when the user reloads while a connection is already starting', async () => {
    const delayed = child(new LocalMcpProcess(['lookup'], undefined, ['initialize']));
    const { registry, manager } = setup();
    const config = server('catalog');
    const first = manager.syncWithSettings([config]);
    const second = manager.syncWithSettings([config]);
    let secondDone = false;
    void second.then(() => { secondDone = true; });
    await Promise.resolve();
    await Promise.resolve();
    expect(secondDone).toBe(false);
    delayed.reply('initialize');

    for (const statuses of await Promise.all([first, second])) {
      expect(statuses).toMatchObject([{ status: 'connected', toolCount: 1 }]);
    }
    expect(registry.get('mcp_catalog_lookup')).toBeDefined();
    expect(spawn).toHaveBeenCalledOnce();
  });

  it('will not register an old connection result when settings change during discovery', async () => {
    const old = child(new LocalMcpProcess(['old'], undefined, ['tools/list']));
    const { registry, manager } = setup();
    const config = server('catalog');
    const before = manager.syncWithSettings([config]);
    await vi.waitFor(() => expect(old.requests.some((rpc) => rpc.method === 'tools/list')).toBe(true));

    child(new LocalMcpProcess(['current']));
    old.reply('tools/list');
    const after = manager.syncWithSettings([{ ...config, name: 'new_catalog', command: 'another-local-mcp-fixture' }]);
    await Promise.all([before, after]);
    expect(old.kill).toHaveBeenCalledOnce();
    expect(registry.get('mcp_catalog_old')).toBeUndefined();
    expect(registry.get('mcp_new_catalog_current')).toBeDefined();
    expect(manager.getStatuses()).toMatchObject([{ status: 'connected', tools: ['current'] }]);

    manager.shutdown();
    expect(registry.get('mcp_new_catalog_current')).toBeUndefined();
  });

  it('returns the tool’s explicit error as a failure without disconnecting it', async () => {
    const failed = { isError: true, content: [{ type: 'text', text: 'Item was unavailable' }] };
    const instance = child(new LocalMcpProcess(['lookup'], failed));
    const { registry, reload, manager } = setup(server('catalog'));
    await reload();
    expect(await registry.execute('mcp_catalog_lookup', { id: 'fixture' }, { repoPath: '.' })).toMatchObject({
      ok: false, data: failed, error: 'Item was unavailable', preview: expect.stringContaining('Item was unavailable'),
    });
    expect(manager.getStatuses()).toMatchObject([{ status: 'connected', toolCount: 1 }]);

    const succeeded = { isError: false, content: [{ type: 'text', text: 'Item was found' }] };
    instance.result = succeeded;
    expect(await registry.execute('mcp_catalog_lookup', { id: 'fixture' }, { repoPath: '.' })).toMatchObject({
      ok: true, data: succeeded,
    });
  });
});
