import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { logger } from '../logging/logger.js';
import { resolveWorkspacePath } from '../tools/path-guard.js';

const fingerprint = z.union([z.literal('missing'), z.string().regex(/^[a-f0-9]{64}$/)]);
const image = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('missing') }).strict(),
  z.object({
    kind: z.literal('file'),
    bytes: z.string(),
    mode: z.number().int().min(0).max(0o777),
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }).strict(),
]);
const manifestSchema = z.object({
  version: z.literal(2),
  id: z.string(),
  taskId: z.string(),
  nodeId: z.string(),
  nodeTitle: z.string(),
  repoPath: z.string().min(1),
  gitRef: z.string().optional(),
  createdAt: z.number(),
  files: z.array(z.object({
    path: z.string().min(1),
    before: image,
    after: fingerprint,
  })).min(1),
});

export type CheckpointManifest = z.infer<typeof manifestSchema>;
export type FileImage = z.infer<typeof image>;
export interface RestoreCheckpointResult {
  checkpointId: string;
  restoredFiles: string[];
  deletedFiles: string[];
}

function digest(bytes: Buffer, mode: number): string {
  return createHash('sha256').update(String(mode)).update(':').update(bytes).digest('hex');
}

export function fileVersion(file: FileImage): string {
  return file.kind === 'missing' ? 'missing' : file.sha256;
}

/** Reject links and special files; only a missing entry denotes absence, never an I/O failure. */
export async function readFileImage(repoPath: string, relative: string): Promise<FileImage> {
  const { absPath, relPath } = resolveWorkspacePath(repoPath, relative);
  if (relPath === '.' || relPath !== relative) throw new Error(`无效的快照路径：${relative}`);
  let current = repoPath;
  for (const part of relPath.split('/')) {
    current = path.join(current, part);
    const stat = await fs.lstat(current).catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (!stat) return { kind: 'missing' };
    if (current !== absPath && stat.isDirectory()) continue;
    if (current !== absPath || !stat.isFile() || stat.nlink !== 1) {
      throw new Error(`快照仅支持普通文件，不能安全操作目录或链接：${relative}`);
    }
    const bytes = await fs.readFile(absPath);
    const end = await fs.lstat(absPath);
    if (stat.dev !== end.dev || stat.ino !== end.ino || stat.ctimeMs !== end.ctimeMs ||
        stat.mtimeMs !== end.mtimeMs || bytes.length !== end.size) {
      throw new Error(`读取快照时文件发生变化：${relative}`);
    }
    const mode = stat.mode & 0o777;
    return { kind: 'file', bytes: bytes.toString('base64'), mode, sha256: digest(bytes, mode) };
  }
  throw new Error(`无效的快照路径：${relative}`);
}

function assertValidImage(file: FileImage): void {
  if (file.kind === 'missing') return;
  const bytes = Buffer.from(file.bytes, 'base64');
  if (bytes.toString('base64') !== file.bytes || digest(bytes, file.mode) !== file.sha256) {
    throw new Error('快照内容校验失败，已拒绝回退');
  }
}

async function assertUnchanged(root: string, entry: CheckpointManifest['files'][number]) {
  if (fileVersion(await readFileImage(root, entry.path)) !== entry.after) {
    throw new Error(`文件在节点执行后发生改变，已拒绝覆盖：${entry.path}`);
  }
}

export class CheckpointManager {
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.join(dataDir, 'checkpoints');
  }

  public async saveCheckpoint(manifest: CheckpointManifest): Promise<string> {
    const dir = path.join(this.baseDir, this.safeSegment(manifest.taskId));
    await fs.mkdir(dir, { recursive: true, mode: 0o700 });
    const filePath = path.join(dir, `${this.safeSegment(manifest.id)}.json`);
    await fs.writeFile(filePath, JSON.stringify(manifest), { flag: 'wx', mode: 0o600 });
    logger.info('checkpoint', 'Saved node checkpoint', {
      taskId: manifest.taskId,
      nodeId: manifest.nodeId,
      checkpointId: manifest.id,
      fileCount: manifest.files.length,
    });
    return manifest.id;
  }

  public async getCheckpoint(taskId: string, checkpointId: string): Promise<CheckpointManifest | null> {
    const filePath = path.join(
      this.baseDir,
      this.safeSegment(taskId),
      `${this.safeSegment(checkpointId)}.json`,
    );
    const raw = await fs.readFile(filePath, 'utf8').catch((err: NodeJS.ErrnoException) => {
      if (err.code === 'ENOENT') return null;
      throw err;
    });
    if (raw === null) return null;
    let value: unknown;
    try {
      value = JSON.parse(raw);
    } catch {
      throw new Error('快照文件损坏，已拒绝回退');
    }
    const parsed = manifestSchema.safeParse(value);
    if (!parsed.success || parsed.data.id !== checkpointId || parsed.data.taskId !== taskId) {
      throw new Error('快照为旧版、损坏或不属于当前任务，无法安全回退');
    }
    return parsed.data;
  }

  public async restoreCheckpoint(
    taskId: string,
    checkpointId: string,
    expectedRepoPath?: string,
    _legacyFiles?: string[],
  ): Promise<RestoreCheckpointResult> {
    // A raw Git ref cannot establish what the node actually changed or whether the
    // user edited those files later. Never fall back to checking out artifact paths.
    const manifest = await this.getCheckpoint(taskId, checkpointId);
    if (!manifest) throw new Error(`未找到可恢复的快照数据：${checkpointId}`);
    const root = await fs.realpath(expectedRepoPath ?? manifest.repoPath);
    if (root !== manifest.repoPath) throw new Error('快照与当前工作区不匹配，已拒绝回退');

    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];
    const seen = new Set<string>();
    // Validate the entire set first: a conflict in the last file must not change the first.
    for (const entry of manifest.files) {
      if (seen.has(entry.path) || fileVersion(entry.before) === entry.after) {
        throw new Error('快照包含重复或无效的修改，已拒绝回退');
      }
      seen.add(entry.path);
      assertValidImage(entry.before);
      await assertUnchanged(root, entry);
    }

    // Restore original bytes before removing node-created files (notably for moves).
    for (const entry of manifest.files) {
      if (entry.before.kind === 'missing') continue;
      const { absPath } = resolveWorkspacePath(root, entry.path);
      const dir = path.dirname(absPath);
      await fs.mkdir(dir, { recursive: true });
      const temp = path.join(dir, `.orkeva-restore-${randomUUID()}`);
      const handle = await fs.open(temp, 'wx', 0o600);
      try {
        try {
          await handle.writeFile(Buffer.from(entry.before.bytes, 'base64'));
          await handle.chmod(entry.before.mode);
        } finally {
          await handle.close();
        }
        await assertUnchanged(root, entry);
        // link() installs a previously deleted file without overwriting a competing creation.
        if (entry.after === 'missing') await fs.link(temp, absPath);
        else await fs.rename(temp, absPath);
        restoredFiles.push(entry.path);
      } finally {
        await fs.unlink(temp).catch(() => {});
      }
    }
    for (const entry of manifest.files) {
      if (entry.before.kind !== 'missing') continue;
      await assertUnchanged(root, entry);
      await fs.unlink(resolveWorkspacePath(root, entry.path).absPath);
      deletedFiles.push(entry.path);
    }
    logger.info('checkpoint', 'Restored node checkpoint from manifest', {
      taskId, checkpointId, restoredFiles, deletedFiles,
    });
    return { checkpointId, restoredFiles, deletedFiles };
  }

  public async cleanupTask(taskId: string): Promise<void> {
    const dir = path.join(this.baseDir, this.safeSegment(taskId));
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  private safeSegment(val: string): string {
    if (!/^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(val) || val === 'worktrees') {
      throw new Error('无效的快照标识');
    }
    return val;
  }
}
