import { afterEach, describe, expect, it, vi } from 'vitest';
import { readMcpCatalogSnapshot, type McpCatalogSnapshot } from '../../services/mcp-tool-catalog';
import { createMcpCatalogResource } from './mcp-catalog-owner';

const empty: McpCatalogSnapshot = { tools: [], mcpServers: [] };
const disconnected: McpCatalogSnapshot = { tools: [], mcpServers: [
  { id: 'meter', name: 'Meter', enabled: true, status: 'disconnected', toolCount: 0, tools: [] },
] };
const connected: McpCatalogSnapshot = {
  tools: [{ name: 'fresh-meter', category: 'mcp', permission: 'execute', description: 'Synthetic', descriptionZh: '合成', source: 'mcp', serverName: 'Meter' }],
  mcpServers: [{ id: 'meter', name: 'Meter', enabled: true, status: 'connected', toolCount: 1, tools: ['fresh-meter'] }],
};
const later: McpCatalogSnapshot = { tools: [], mcpServers: [{ ...disconnected.mcpServers[0]!, status: 'error' }] };
function pending<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
afterEach(() => vi.useRealTimers());

describe('complete MCP catalog receipts', () => {
  it('accepts genuine empty and populated complete snapshots', () => {
    expect(readMcpCatalogSnapshot(empty)).toEqual(empty);
    expect(readMcpCatalogSnapshot(connected)).toEqual(connected);
  });

  it.each([
    { tools: [] },
    { mcpServers: [] },
    { tools: [], mcpServers: [{ id:'meter', name:'Meter', enabled:true, status:'connected', toolCount:1, tools:[] }] },
    { tools: [{name:'bad',category:'unknown',permission:'read',description:'x',descriptionZh:'x'}], mcpServers: [] },
  ])('rejects a partial or contradictory receipt without mixing it into previous data', value => {
    expect(() => readMcpCatalogSnapshot(value)).toThrow('Invalid MCP catalog receipt');
  });
});

describe('owned MCP catalog resource', () => {
  it.each(['success', 'failure'] as const)('retires an earlier read (%s) when a real reconnect confirms both arrays', async kind => {
    const old = pending<McpCatalogSnapshot>(), read = vi.fn().mockReturnValueOnce(old.promise);
    const reconnect = vi.fn().mockResolvedValue(connected);
    const resource = createMcpCatalogResource({ read, reconnect });
    const dispose = resource.mount();
    expect(resource.getSnapshot()).toMatchObject({phase:'loading',snapshot:null});
    await resource.reconnect();
    expect(resource.getSnapshot()).toMatchObject({phase:'ready',snapshot:connected,reconnecting:false});
    if (kind === 'failure') old.reject(new Error('old 503')); else old.resolve(disconnected);
    await flush();
    expect(resource.getSnapshot()).toMatchObject({phase:'ready',snapshot:connected});
    expect(read).toHaveBeenCalledTimes(1);
    expect(reconnect).toHaveBeenCalledTimes(1);
    dispose();
  });

  it('distinguishes failed unknown, valid empty and confirmed refresh failure; pure retry does not reconnect', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(connected).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(later);
    const reconnect = vi.fn();
    const resource = createMcpCatalogResource({ read, reconnect });
    const dispose = resource.mount(); await flush();
    expect(resource.getSnapshot()).toMatchObject({phase:'error',failure:'read',snapshot:null});
    await resource.read(); expect(resource.getSnapshot()).toMatchObject({phase:'ready',snapshot:empty});
    await resource.read(); await resource.read();
    expect(resource.getSnapshot()).toMatchObject({phase:'error',failure:'read',snapshot:connected});
    await resource.read(); expect(resource.getSnapshot()).toMatchObject({phase:'ready',snapshot:later});
    expect(reconnect).not.toHaveBeenCalled();
    dispose();
  });

  it('keeps a reconnect exclusive and coalesces a read requested during reconnect into a subsequent authoritative GET', async () => {
    const mutation = pending<McpCatalogSnapshot>(), follow = pending<McpCatalogSnapshot>();
    const read = vi.fn().mockResolvedValueOnce(disconnected).mockReturnValueOnce(follow.promise);
    const reconnect = vi.fn().mockReturnValueOnce(mutation.promise);
    const resource = createMcpCatalogResource({ read, reconnect });
    const dispose = resource.mount(); await flush();
    const flight = resource.reconnect();
    expect(await resource.reconnect()).toBeNull();
    await resource.read(); await resource.read();
    expect(read).toHaveBeenCalledTimes(1);
    mutation.resolve(connected); await flight;
    expect(resource.getSnapshot()).toMatchObject({phase:'loading',snapshot:connected,reconnecting:false});
    expect(read).toHaveBeenCalledTimes(2);
    follow.resolve(later); await flush();
    expect(resource.getSnapshot()).toMatchObject({phase:'ready',snapshot:later});
    dispose();
  });

  it('retires GETs from closed views, and preserves one external POST across reopening without old notifications', async () => {
    const old = pending<McpCatalogSnapshot>(), mutation = pending<McpCatalogSnapshot>(), follow = pending<McpCatalogSnapshot>();
    const read = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(follow.promise);
    const reconnect = vi.fn().mockReturnValueOnce(mutation.promise);
    const resource = createMcpCatalogResource({ read, reconnect });
    const first = resource.mount();
    const flight = resource.reconnect(); first();
    const reopened = resource.mount();
    expect(resource.getSnapshot().reconnecting).toBe(true);
    expect(await resource.reconnect()).toBeNull();
    old.reject(new Error('retired read'));
    await flush(); expect(resource.getSnapshot()).toMatchObject({phase:'loading',snapshot:null,reconnecting:true});
    mutation.resolve(connected); await flight;
    expect(reconnect).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(2);
    follow.resolve(later); await flush();
    expect(resource.getSnapshot()).toMatchObject({phase:'ready',snapshot:later,reconnecting:false});
    reopened();
  });

  it.each(['success', 'failure'] as const)('a closed read (%s) cannot replace a newer section receipt even without reconnect', async kind => {
    const old = pending<McpCatalogSnapshot>();
    const read = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(connected);
    const resource = createMcpCatalogResource({ read, reconnect: vi.fn() });
    const first = resource.mount(); first();
    const second = resource.mount(); await flush();
    if (kind==='success') old.resolve(disconnected); else old.reject(new Error('stale 503'));
    await flush(); expect(resource.getSnapshot()).toMatchObject({phase:'ready',snapshot:connected});
    second();
  });

  it('invalidates an earlier read after a configuration acknowledgement and reads a genuinely later snapshot', async () => {
    vi.useFakeTimers();
    const old = pending<McpCatalogSnapshot>(), read = vi.fn().mockReturnValueOnce(old.promise).mockResolvedValueOnce(connected);
    const reconnect = vi.fn().mockResolvedValue(later);
    const resource = createMcpCatalogResource({ read, reconnect });
    const dispose=resource.mount();
    const finish=resource.beginConfiguration()!;
    expect(resource.getSnapshot().configurationPending).toBe(1);
    expect(await resource.reconnect()).toBeNull();
    finish(true, 900); finish(true, 900);
    old.resolve(disconnected); await flush();
    expect(resource.getSnapshot()).toMatchObject({snapshot:null,phase:'loading',configurationPending:0});
    await vi.advanceTimersByTimeAsync(900);
    expect(resource.getSnapshot()).toMatchObject({snapshot:connected,phase:'ready'});
    expect(read).toHaveBeenCalledTimes(2);
    expect(reconnect).not.toHaveBeenCalled();
    dispose();
  });

  it('cancels scheduled reads when the last view closes and permits a fresh read on reopening', async () => {
    vi.useFakeTimers();
    const read = vi.fn().mockResolvedValueOnce(disconnected).mockResolvedValueOnce(connected);
    const resource = createMcpCatalogResource({ read, reconnect: vi.fn() });
    const first=resource.mount(); await flush();
    resource.beginConfiguration()!(true, 600); first();
    await vi.advanceTimersByTimeAsync(600); expect(read).toHaveBeenCalledTimes(1);
    const next=resource.mount(); await flush();
    expect(resource.getSnapshot()).toMatchObject({snapshot:connected,phase:'ready'});
    expect(read).toHaveBeenCalledTimes(2);
    next();
  });
});
