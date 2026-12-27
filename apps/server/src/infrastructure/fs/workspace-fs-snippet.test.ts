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

  it('reports character truncation for 69 lines of 21,595 UTF-16 units at both budgets', async () => {
    const sample = ('a'.repeat(313) + '\n').repeat(68) + 'b'.repeat(243);
    expect(sample.length).toBe(21_595);
    await fs.writeFile(path.join(root, 'report.md'), sample);
    expect(await reader.readFilePreview(root, 'report.md', 300, 16_000)).toEqual({
      content: sample.slice(0, 16_000), truncated: true,
    });
    expect(await reader.readFilePreview(root, 'report.md', 180, 8_000)).toEqual({
      content: sample.slice(0, 8_000), truncated: true,
    });
    await fs.writeFile(path.join(root, 'report.md'), sample.slice(0, 16_000));
    expect(await reader.readFilePreview(root, 'report.md', 300, 16_000)).toEqual({
      content: sample.slice(0, 16_000), truncated: false,
    });
  });

  it('reports only actual omitted lines at the line boundary', async () => {
    const lines = Array.from({ length: 300 }, () => '甲');
    await fs.writeFile(path.join(root, 'lines.md'), lines.join('\r\n'));
    expect(await reader.readFilePreview(root, 'lines.md', 300, 16_000)).toEqual({
      content: lines.join('\n'), truncated: false,
    });
    expect(await reader.readFilePreview(root, 'lines.md', 180, 8_000)).toEqual({
      content: lines.slice(0, 180).join('\n'), truncated: true,
    });
    await fs.appendFile(path.join(root, 'lines.md'), '\r\nlast');
    expect(await reader.readFilePreview(root, 'lines.md', 300, 16_000)).toEqual({
      content: lines.join('\n'), truncated: true,
    });
  });

  it('accounts for CRLF normalization and whole Unicode scalars at exact limits', async () => {
    await fs.writeFile(path.join(root, 'unicode.md'), '甲\r\n🎨');
    expect(await reader.readFilePreview(root, 'unicode.md', 2, 4)).toEqual({ content: '甲\n🎨', truncated: false });
    expect(await reader.readFilePreview(root, 'unicode.md', 2, 3)).toEqual({ content: '甲\n', truncated: true });
    expect(await reader.readFilePreview(root, 'unicode.md', 3, 4)).toEqual({ content: '甲\n🎨', truncated: false });
  });

  it('distinguishes empty text, unavailable files, directories and binary samples', async () => {
    await fs.writeFile(path.join(root, 'blank.txt'), '');
    await fs.writeFile(path.join(root, 'sample.bin'), Buffer.from([1, 0, 2]));
    expect(await reader.readFileSnippet(root, 'blank.txt')).toBe('');
    expect(await reader.readFileSnippet(root, 'missing.txt')).toBeNull();
    expect(await reader.readFileSnippet(root, '.')).toBeNull();
    expect(await reader.readFileSnippet(root, 'sample.bin')).toBe('[binary file omitted]');
    expect(await reader.readFilePreview(root, 'blank.txt', 300, 16_000)).toEqual({ content: '', truncated: false });
    expect(await reader.readFilePreview(root, 'sample.bin', 300, 16_000)).toEqual({
      content: '[binary file omitted]', truncated: false,
    });
    expect(await reader.readFilePreview(root, 'missing.txt')).toBeNull();
  });
});
