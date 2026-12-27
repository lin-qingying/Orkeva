import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LocalWorkspaceFs } from './workspace-fs.js';

describe('local workspace text previews', () => {
  const reader = new LocalWorkspaceFs();
  let root: string;
  beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), 'orkeva-text-preview-')); });
  afterEach(async () => { vi.restoreAllMocks(); await fs.rm(root, { recursive: true, force: true }); });

  it('normalizes CRLF, preserves blank lines and supports both independent limits', async () => {
    await fs.mkdir(path.join(root, 'notes'));
    await fs.writeFile(path.join(root, 'notes', 'plan.md'), '甲\r\n\r\n🎨稿\nfinal');
    const read = (lines: number, chars?: number) => reader.readFileSnippet(root, 'notes/plan.md', lines, chars);
    expect(await read(2)).toBe('甲\n');
    expect(await read(3)).toBe('甲\n\n🎨稿');
    expect(await read(3, 4)).toBe('甲\n\n'); // Never emit half a scalar.
    expect(await read(3, 5)).toBe('甲\n\n🎨');
    expect(await read(3, 0)).toBe('');
  });

  it('reads a bounded prefix of a long single line and decodes across read boundaries', async () => {
    const sample = 'x'.repeat(4095) + '🗂' + '汉'.repeat(100_000);
    await fs.writeFile(path.join(root, 'events.txt'), sample);
    const open = fs.open.bind(fs);
    let bytesRead = 0;
    vi.spyOn(fs, 'open').mockImplementation(async (...args) => {
      const handle = await open(...args);
      const read = handle.read.bind(handle);
      vi.spyOn(handle, 'read').mockImplementation(async (...params: Parameters<typeof read>) => {
        const result = await read(...params);
        bytesRead += result.bytesRead;
        return result;
      });
      return handle;
    });
    expect(await reader.readFileSnippet(root, 'events.txt', 1, 4100)).toBe('x'.repeat(4095) + '🗂汉汉汉');
    expect(bytesRead).toBeGreaterThan(4096);
    expect(bytesRead).toBeLessThan(13_000);
  });

  it('preserves the complete legacy line while an attachment caller gets a bounded prefix', async () => {
    const line = 'a'.repeat(70_000) + '🎨';
    await fs.writeFile(path.join(root, 'long.md'), line + '\r\nnext');
    expect(await reader.readFileSnippet(root, 'long.md', 1)).toBe(line);
    expect(await reader.readFileSnippet(root, 'long.md', 1, 500)).toBe(line.slice(0, 500));
    expect(await reader.readFileSnippet(root, 'long.md', 1, 70_000)).toBe(line.slice(0, 65_536));
  });

  it('distinguishes empty text, unavailable files, directories and binary samples', async () => {
    await fs.writeFile(path.join(root, 'blank.txt'), '');
    await fs.writeFile(path.join(root, 'sample.bin'), Buffer.from([1, 0, 2]));
    expect(await reader.readFileSnippet(root, 'blank.txt')).toBe('');
    expect(await reader.readFileSnippet(root, 'missing.txt')).toBeNull();
    expect(await reader.readFileSnippet(root, '.')).toBeNull();
    expect(await reader.readFileSnippet(root, 'sample.bin')).toBe('[binary file omitted]');
  });
});
