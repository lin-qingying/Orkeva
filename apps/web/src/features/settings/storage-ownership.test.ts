import { describe, expect, it, vi } from 'vitest';
import { StorageCategoryIdSchema, type DiskStorageOverview } from '@orkeva/shared';
import { readStorageOverview, readStorageCleanup, readStorageFolderOpen, type DisposableStorageCategory, type StorageCleanupReceipt } from '../../services/storage-snapshot';
import { createOwnedSnapshotResource } from './owned-snapshot-resource';
import { createActionLeases } from '../../components/ui/action-leases';

const snapshot = (cache: number, logs: number): DiskStorageOverview => ({
  rootPath: '/synthetic-data', scannedAt: 100, totalBytes: cache + logs,
  categories: StorageCategoryIdSchema.options.map(id => {
    const bytes = id === 'cache' ? cache : id === 'logs' ? logs : 0;
    return { id, path: '/synthetic-data/' + id, bytes, fileCount: bytes ? 1 : 0, cleanable: id === 'cache' || id === 'logs' };
  }),
});
const full = snapshot(700, 20), cleaned = snapshot(0, 20), empty = snapshot(0, 0);
function pending<T>() {
  let resolve!: (value: T) => void, reject!: (error: Error) => void;
  const promise = new Promise<T>((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
}
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
function create(read: () => Promise<DiskStorageOverview>, mutate: (id: DisposableStorageCategory) => Promise<StorageCleanupReceipt>) {
  return createOwnedSnapshotResource({ read, mutate, snapshotFromReceipt: receipt => receipt.overview });
}

describe('complete storage receipts', () => {
  it('accepts full and genuinely empty scans, partial cleanup (e.g. a locked file) and exact folder acknowledgement', () => {
    expect(readStorageOverview({ storage: empty })).toEqual(empty);
    expect(readStorageOverview({ storage: full })).toEqual(full);
    const partial = { freedBytes: 10, overview: snapshot(690, 20) };
    expect(readStorageCleanup(partial)).toEqual(partial);
    expect(readStorageFolderOpen({ ok: true })).toEqual({ ok: true });
  });
  it.each([
    null, {}, { storage: {} },
    { storage: { ...full, categories: full.categories.slice(1) } },
    { storage: { ...full, categories: [...full.categories.slice(1), full.categories[1]] } },
    { storage: { ...full, rootPath: '' } },
    { storage: { ...full, totalBytes: 700 } },
    { storage: { ...full, categories: full.categories.map(cat => cat.id === 'cache' ? { ...cat, bytes: -1 } : cat) } },
  ])('rejects incomplete or contradictory scans', value => {
    expect(() => readStorageOverview(value)).toThrow('Invalid storage');
  });
  it.each([{}, { freedBytes: 700 }, { freedBytes: -1, overview: cleaned }, { freedBytes: '700', overview: cleaned }, { freedBytes: 700, overview: {} }])(
    'does not claim a malformed cleanup succeeded', value => {
      expect(() => readStorageCleanup(value)).toThrow('Invalid storage');
    },
  );
  it.each([null, {}, { ok: false }, { ok: 'true' }])('rejects false or weak open acknowledgement', value => {
    expect(() => readStorageFolderOpen(value)).toThrow();
  });
});

describe('owned storage snapshot', () => {
  it.each(['success', 'failure'] as const)('an obsolete scan (%s) cannot overwrite a confirmed cleanup', async kind => {
    const old = pending<DiskStorageOverview>();
    const read = vi.fn().mockResolvedValueOnce(full).mockReturnValueOnce(old.promise);
    const mutate = vi.fn().mockResolvedValue({ freedBytes: 700, overview: cleaned });
    const resource = create(read, mutate), retire = resource.mount(); await flush();
    void resource.read();
    const receipt = await resource.mutate('cache');
    expect(receipt).toEqual({ freedBytes: 700, overview: cleaned });
    if (kind === 'success') old.resolve(full); else old.reject(new Error('old 503'));
    await flush();
    expect(resource.getSnapshot()).toMatchObject({ phase: 'ready', snapshot: cleaned, pending: null });
    expect(mutate.mock.calls).toEqual([['cache']]);
    retire();
  });
  it('distinguishes unknown, genuine zero, confirmed failed refresh, and failed/weak cleanup without repeating it', async () => {
    const read = vi.fn().mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(empty).mockResolvedValueOnce(full)
      .mockRejectedValueOnce(new Error('503')).mockResolvedValueOnce(cleaned);
    const mutate = vi.fn().mockImplementation(async () => readStorageCleanup({ freedBytes: 700 }));
    const resource = create(read, mutate), retire = resource.mount(); await flush();
    expect(resource.getSnapshot()).toMatchObject({ phase:'error', failure:'read', snapshot:null });
    await resource.read(); expect(resource.getSnapshot()).toMatchObject({ phase:'ready', snapshot:empty });
    await resource.read(); await resource.read();
    expect(resource.getSnapshot()).toMatchObject({ phase:'error', failure:'read', snapshot:full });
    expect(await resource.mutate('cache')).toBeNull();
    expect(resource.getSnapshot()).toMatchObject({ phase:'error', failure:'cache', snapshot:full });
    await resource.read();
    expect(resource.getSnapshot()).toMatchObject({ phase:'ready', snapshot:cleaned });
    expect(mutate.mock.calls).toEqual([['cache']]);
    retire();
  });
  it('serializes the full-snapshot writes across cache/log targets and visits, and accepts a truly later scan', async () => {
    const mutation = pending<StorageCleanupReceipt>(), laterRead = pending<DiskStorageOverview>();
    const read = vi.fn().mockResolvedValueOnce(full).mockReturnValueOnce(laterRead.promise);
    const mutate = vi.fn().mockReturnValueOnce(mutation.promise);
    const resource = create(read, mutate), first = resource.mount(); await flush();
    const flight = resource.mutate('cache');
    expect(await resource.mutate('logs')).toBeNull();
    first(); const second = resource.mount();
    expect(resource.getSnapshot()).toMatchObject({ pending:'cache', snapshot:full });
    expect(await resource.mutate('cache')).toBeNull();
    await resource.read(); expect(read).toHaveBeenCalledTimes(1);
    mutation.resolve({ freedBytes:700, overview:cleaned }); await flight;
    expect(resource.getSnapshot()).toMatchObject({ pending:null, phase:'loading', snapshot:cleaned });
    expect(read).toHaveBeenCalledTimes(2);
    laterRead.resolve(empty); await flush();
    expect(resource.getSnapshot()).toMatchObject({ phase:'ready', snapshot:empty });
    expect(mutate.mock.calls).toEqual([['cache']]);
    second();
  });
  it('folder action lease is independent of snapshot writes and survives a view change', async () => {
    const clean = pending<StorageCleanupReceipt>();
    const resource = create(vi.fn().mockResolvedValue(full), vi.fn().mockReturnValue(clean.promise));
    const lease = createActionLeases(); const first = resource.mount(); await flush();
    const flight = resource.mutate('cache'), release = lease.begin('folder')!;
    first(); const second = resource.mount();
    expect(lease.begin('folder')).toBeNull();
    expect(resource.getSnapshot().pending).toBe('cache');
    release(); expect(lease.busy('folder')).toBe(false);
    clean.resolve({ freedBytes:700, overview:cleaned }); await flight;
    second();
  });
});
