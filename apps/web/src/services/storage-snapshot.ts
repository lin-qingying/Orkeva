import { DiskStorageOverviewSchema, StorageCategoryIdSchema, type DiskStorageOverview } from '@orkeva/shared';

export type DisposableStorageCategory = 'cache' | 'logs';
export type StorageCleanupReceipt = { freedBytes: number; overview: DiskStorageOverview };

function object(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid storage receipt');
  return value as Record<string, unknown>;
}

/** Both scan and cleanup acknowledge one complete, internally consistent disk snapshot. */
function snapshot(value: unknown): DiskStorageOverview {
  const parsed = DiskStorageOverviewSchema.safeParse(value);
  if (!parsed.success) throw new Error('Invalid storage snapshot');
  const overview = parsed.data;
  const ids = new Set(overview.categories.map(category => category.id));
  if (!overview.rootPath.trim() || !Number.isFinite(overview.scannedAt) ||
      !Number.isSafeInteger(overview.totalBytes) ||
      overview.categories.length !== StorageCategoryIdSchema.options.length ||
      StorageCategoryIdSchema.options.some(id => !ids.has(id)) ||
      overview.categories.some(category => !category.path.trim() || !Number.isSafeInteger(category.bytes) || !Number.isSafeInteger(category.fileCount)) ||
      overview.categories.reduce((sum, category) => sum + category.bytes, 0) !== overview.totalBytes) {
    throw new Error('Invalid storage snapshot');
  }
  return overview;
}

export function readStorageOverview(value: unknown): DiskStorageOverview {
  return snapshot(object(value).storage);
}

export function readStorageCleanup(value: unknown): StorageCleanupReceipt {
  const receipt = object(value);
  if (typeof receipt.freedBytes !== 'number' || !Number.isSafeInteger(receipt.freedBytes) || receipt.freedBytes < 0) {
    throw new Error('Invalid storage cleanup receipt');
  }
  return { freedBytes: receipt.freedBytes, overview: snapshot(receipt.overview) };
}

export function readStorageFolderOpen(value: unknown): { ok: true } {
  if (object(value).ok !== true) throw new Error('Could not open the data folder');
  return { ok: true };
}
