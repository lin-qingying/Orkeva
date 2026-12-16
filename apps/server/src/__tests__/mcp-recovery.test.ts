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
type RpcReply = { result: unknown } | { error: { code: number; message: string } };
class LocalMcpProcess extends EventEmitter {
  readonly stdin = new PassThrough();
  readonly stdout = new PassThrough();
  readonly stderr = new PassThrough();
  readonly kill = vi.fn();
  readonly requests: RpcFrame[] = [];
  onList?: (params: RpcFrame['params']) => RpcReply | undefined;
  splitReplyAt?: string;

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

  reply(method: string, override?: RpcReply): void {
    const request = [...this.requests].reverse().find((it) => it.method === method);
    if (!request?.id) throw new Error('No matching request: ' + method);
    const payload = override ?? (method === 'tools/list' && this.onList ? this.onList(request.params) : {
      result: method === 'tools/list'
        ? { tools: this.tools.map((name) => ({ name })) }
        : method === 'tools/call' ? this.result : {},
    });
    if (!payload) return;
    const bytes = Buffer.from(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...payload }) + '\n');
    const at = this.splitReplyAt ? bytes.indexOf(this.splitReplyAt) : -1;
    if (at < 0) {
      this.stdout.write(bytes);
    } else {
      // Model a normal pipe split in the middle of a multibyte UTF-8 character.
      this.stdout.write(bytes.subarray(0, at + 1));
      this.stdout.write(bytes.subarray(at + 1));
    }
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
  vi.useRealTimers();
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

function listPage(names: string[], nextCursor?: unknown): RpcReply {
  return {
    result: {
      tools: names.map((name) => ({ name })),
      ...(nextCursor === undefined ? {} : { nextCursor }),
    },
  };
}

function listing(onList: NonNullable<LocalMcpProcess['onList']>) {
  const proc = child();
  proc.onList = onList;
  return proc;
}

function attempts(proc: LocalMcpProcess) {
  return proc.requests.filter((frame) => frame.method === 'tools/list').map((frame) => frame.params);
}

describe('MCP tools/list pagination over the local transport', () => {
  it('reads variable-length/empty pages and forwards opaque cursors exactly, including an empty token', async () => {
    const opaque = '  next/+?季🎈=' + ' ';
    const proc = listing(({ cursor }) => {
      if (cursor === undefined) return listPage(['first'], opaque);
      if (cursor === opaque) return listPage([], '');
      if (cursor === '') return listPage(['second', 'third']);
      return { error: { code: -32602, message: 'Unexpected fixture cursor' } };
    });
    proc.splitReplyAt = '🎈';
    const { registry, reload } = setup(server('catalog'));
    expect(await reload()).toMatchObject([{ status: 'connected', toolCount: 3, tools: ['first', 'second', 'third'] }]);
    expect(attempts(proc)).toEqual([{}, { cursor: opaque }, { cursor: '' }]);
    expect(await registry.execute('mcp_catalog_third', { item: 'fixture' }, { repoPath: '.' })).toMatchObject({ ok: true });
    expect(proc.requests.at(-1)).toMatchObject({ method: 'tools/call', params: { name: 'third' } });
    await reload();
    expect(attempts(proc)).toHaveLength(3);
  });

  it.each(['cycle', 'RPC failure', 'malformed cursor', 'malformed page'] as const)(
    'publishes nothing on a %s and reconnects from a clean first page',
    async (failure) => {
      const first = 'opaque-first-fixture';
      const second = 'opaque-second-fixture';
      const broken = listing(({ cursor }) => {
        if (cursor === undefined) return listPage(['incomplete'], first);
        if (failure === 'cycle') return listPage([], cursor === first ? second : first);
        if (failure === 'malformed cursor') return listPage(['late'], null);
        if (failure === 'malformed page') return { result: { nextCursor: second } };
        return { error: { code: -32602, message: 'Page unavailable: ' + first } };
      });
      const { registry, reload } = setup(server('catalog'));
      const failed = await reload();
      expect(failed).toMatchObject([{ status: 'error', toolCount: 0, tools: [] }]);
      expect(failed[0]?.error).toContain('tools/list');
      expect(failed[0]?.error).not.toContain(first);
      expect(failed[0]?.error).not.toContain(second);
      expect(attempts(broken)).toEqual(failure === 'cycle' ? [{}, { cursor: first }, { cursor: second }] : [{}, { cursor: first }]);
      expect(registry.listDescriptors()).toEqual([]);

      const recovered = listing(({ cursor }) => cursor === undefined ? listPage(['available']) : listPage(['wrong']));
      expect(await reload()).toMatchObject([{ status: 'connected', toolCount: 1, tools: ['available'] }]);
      expect(attempts(recovered)).toEqual([{}]);
      expect(registry.get('mcp_catalog_incomplete')).toBeUndefined();
      expect(registry.get('mcp_catalog_available')).toBeDefined();
    },
  );

  it.each([
    { label: 'missing name', descriptor: { description: 'Incomplete fixture' } },
    { label: 'empty name', descriptor: { name: '' } },
    { label: 'whitespace-only name', descriptor: { name: '   ' } },
    { label: 'missing descriptor', descriptor: null },
  ])('does not publish a partial catalog when the final page has a $label', async ({ descriptor }) => {
    const broken = listing(({ cursor }) => cursor === undefined
      ? listPage(['first'], 'last-page')
      : { result: { tools: [{ name: 'valid_last' }, descriptor] } });
    const { registry, reload } = setup(server('catalog'));
    expect(await reload()).toMatchObject([{
      status: 'error', toolCount: 0, tools: [], error: 'MCP tools/list returned an invalid tool descriptor',
    }]);
    expect(attempts(broken)).toEqual([{}, { cursor: 'last-page' }]);
    expect(registry.listDescriptors()).toEqual([]);

    const recovered = listing(() => listPage(['legacy']));
    expect(await reload()).toMatchObject([{ status: 'connected', toolCount: 1, tools: ['legacy'] }]);
    // Existing servers with no optional schema still receive the original default.
    expect(registry.get('mcp_catalog_legacy')?.rawJsonSchema).toEqual({ type: 'object', properties: {} });
    expect(attempts(recovered)).toEqual([{}]);
  });

  it('discards in-flight pages when settings replace the current discovery', async () => {
    const old = listing(({ cursor }) => cursor === undefined ? listPage(['partial'], 'next') : undefined);
    const config = server('catalog');
    const { manager, registry } = setup();
    const prior = manager.syncWithSettings([config]);
    await vi.waitFor(() => expect(attempts(old)).toEqual([{}, { cursor: 'next' }]));
    expect(manager.getStatuses()).toMatchObject([{ status: 'connecting', toolCount: 0 }]);
    expect(registry.listDescriptors()).toEqual([]);

    const replacement = listing(() => listPage(['new']));
    const current = manager.syncWithSettings([{ ...config, name: 'replacement' }]);
    old.reply('tools/list', listPage(['late'], 'false-continuation'));
    await Promise.all([prior, current]);
    expect(old.kill).toHaveBeenCalledOnce();
    expect(attempts(old)).toEqual([{}, { cursor: 'next' }]);
    expect(attempts(replacement)).toEqual([{}]);
    expect(manager.getStatuses()).toMatchObject([{ status: 'connected', toolCount: 1, tools: ['new'] }]);
    expect(registry.listDescriptors().map((tool) => tool.name)).toEqual(['mcp_replacement_new']);
  });

  it('applies the existing discovery deadline to all sequential pages together', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const delayed = listing(() => undefined);
    const { manager, registry } = setup();
    const pending = manager.syncWithSettings([server('catalog')]);
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts(delayed)).toEqual([{}]);

    await vi.advanceTimersByTimeAsync(7_000);
    delayed.reply('tools/list', listPage(['partial'], 'later'));
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts(delayed)).toEqual([{}, { cursor: 'later' }]);
    await vi.advanceTimersByTimeAsync(4_999);
    expect(manager.getStatuses()).toMatchObject([{ status: 'connecting', toolCount: 0 }]);
    await vi.advanceTimersByTimeAsync(2);
    expect(await pending).toMatchObject([{ status: 'error', toolCount: 0, error: expect.stringContaining('timed out') }]);
    expect(registry.listDescriptors()).toEqual([]);
  });
});
