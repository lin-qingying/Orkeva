import fs from 'node:fs/promises';
import path from 'node:path';

const MIME_TO_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
  'video/mp4': '.mp4',
  'video/webm': '.webm',
  'audio/mpeg': '.mp3',
  'audio/wav': '.wav',
  'audio/ogg': '.ogg',
  'application/pdf': '.pdf',
  'text/plain': '.txt',
  'text/markdown': '.md',
};

const EXT_TO_MIME: Record<string, string> = {
  ...Object.fromEntries(Object.entries(MIME_TO_EXT).map(([m, e]) => [e, m])),
  '.jpeg': 'image/jpeg',
};

/**
 * Manages binary & media assets under `<dataDir>/assets/<taskId>/`
 * (generated images, browser screenshots, user-dropped reference media).
 */
export class LocalAssetStore {
  private readonly assetsRoot: string;

  constructor(dataDir: string) {
    this.assetsRoot = path.join(dataDir, 'assets');
  }

  public async saveBuffer(params: {
    taskId: string;
    buffer: Buffer;
    mimeType: string;
    fileName?: string;
  }): Promise<{ assetUrl: string; fileName: string; absPath: string; mimeType: string }> {
    const safeTask = this.safeSegment(params.taskId);
    const ext =
      (params.fileName ? path.extname(params.fileName).toLowerCase() : '') ||
      MIME_TO_EXT[params.mimeType] ||
      '.bin';
    const base = params.fileName
      ? this.safeSegment(path.basename(params.fileName, path.extname(params.fileName))).slice(0, 32)
      : 'asset';
    const finalName = `${base}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}${ext}`;
    const dir = path.join(this.assetsRoot, safeTask);
    await fs.mkdir(dir, { recursive: true });
    const absPath = path.join(dir, finalName);
    await fs.writeFile(absPath, params.buffer);

    return {
      assetUrl: `/api/assets/${encodeURIComponent(safeTask)}/${encodeURIComponent(finalName)}`,
      fileName: finalName,
      absPath,
      mimeType: params.mimeType || EXT_TO_MIME[ext] || 'application/octet-stream',
    };
  }

  public async readAsset(
    taskId: string,
    fileName: string,
  ): Promise<{ buffer: Buffer; mimeType: string } | null> {
    const safeTask = this.safeSegment(taskId);
    const safeFile = path.basename(fileName);
    const absPath = path.join(this.assetsRoot, safeTask, safeFile);
    try {
      const buffer = await fs.readFile(absPath);
      const ext = path.extname(safeFile).toLowerCase();
      return {
        buffer,
        mimeType: EXT_TO_MIME[ext] || 'application/octet-stream',
      };
    } catch {
      return null;
    }
  }

  public async cleanupTask(taskId: string): Promise<void> {
    const dir = path.join(this.assetsRoot, this.safeSegment(taskId));
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }

  private safeSegment(raw: string): string {
    return raw.replace(/[^a-zA-Z0-9._-]/g, '_') || 'default';
  }
}
