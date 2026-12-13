import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { logger } from '../logging/logger.js';
import { resolveWorkspacePath } from '../tools/path-guard.js';

const execFileAsync = promisify(execFile);

export interface CheckpointManifest {
  id: string;
  taskId: string;
  nodeId: string;
  nodeTitle: string;
  repoPath: string;
  gitRef?: string;
  createdAt: number;
  /** Pre-edit snapshot of every file touched by this node. `null` means file did not exist before. */
  files: Record<string, string | null>;
}

export interface RestoreCheckpointResult {
  checkpointId: string;
  restoredFiles: string[];
  deletedFiles: string[];
}

export class CheckpointManager {
  private readonly baseDir: string;

  constructor(dataDir: string) {
    this.baseDir = path.join(dataDir, 'checkpoints');
  }

  public async saveCheckpoint(manifest: CheckpointManifest): Promise<string> {
    const dir = path.join(this.baseDir, this.safeSegment(manifest.taskId));
    await fs.mkdir(dir, { recursive: true });
    const filePath = path.join(dir, `${this.safeSegment(manifest.id)}.json`);
    await fs.writeFile(filePath, JSON.stringify(manifest, null, 2), 'utf8');
    logger.info('checkpoint', 'Saved node checkpoint', {
      taskId: manifest.taskId,
      nodeId: manifest.nodeId,
      checkpointId: manifest.id,
      fileCount: Object.keys(manifest.files).length,
    });
    return manifest.id;
  }

  public async getCheckpoint(taskId: string, checkpointId: string): Promise<CheckpointManifest | null> {
    const filePath = path.join(
      this.baseDir,
      this.safeSegment(taskId),
      `${this.safeSegment(checkpointId)}.json`,
    );
    try {
      const raw = await fs.readFile(filePath, 'utf8');
      return JSON.parse(raw) as CheckpointManifest;
    } catch {
      return null;
    }
  }

  public async restoreCheckpoint(
    taskId: string,
    checkpointId: string,
    fallbackRepoPath?: string,
    fallbackFiles?: string[],
  ): Promise<RestoreCheckpointResult> {
    const manifest = await this.getCheckpoint(taskId, checkpointId);
    const restoredFiles: string[] = [];
    const deletedFiles: string[] = [];

    if (manifest && Object.keys(manifest.files).length > 0) {
      for (const [relPath, prevContent] of Object.entries(manifest.files)) {
        const { absPath } = resolveWorkspacePath(manifest.repoPath, relPath);
        if (prevContent === null) {
          await fs.rm(absPath, { force: true });
          deletedFiles.push(relPath);
        } else {
          await fs.mkdir(path.dirname(absPath), { recursive: true });
          await fs.writeFile(absPath, prevContent, 'utf8');
          restoredFiles.push(relPath);
        }
      }
      logger.info('checkpoint', 'Restored node checkpoint from manifest', {
        taskId,
        checkpointId,
        restoredFiles,
        deletedFiles,
      });
      return { checkpointId, restoredFiles, deletedFiles };
    }

    // Legacy fallback: attempt git checkout on specified files
    if (fallbackRepoPath && fallbackFiles?.length) {
      const targetRef = manifest?.gitRef || checkpointId || 'HEAD';
      for (const rel of fallbackFiles) {
        try {
          await execFileAsync('git', ['checkout', targetRef, '--', rel], {
            cwd: fallbackRepoPath,
            timeout: 8000,
            windowsHide: true,
          });
          restoredFiles.push(rel);
        } catch {
          // ignore file that was untracked
        }
      }
      return { checkpointId, restoredFiles, deletedFiles };
    }

    throw new Error(`未找到可恢复的快照数据：${checkpointId}`);
  }

  public async cleanupTask(taskId: string): Promise<void> {
    const dir = path.join(this.baseDir, this.safeSegment(taskId));
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  private safeSegment(val: string): string {
    return val.replace(/[^a-zA-Z0-9._-]/g, '_');
  }
}
