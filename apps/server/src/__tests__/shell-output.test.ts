import { EventEmitter } from 'node:events';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { runShellTool } from '../infrastructure/tools/runtime-tools.js';

const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', async (original) => ({
  ...await original<typeof import('node:child_process')>(),
  spawn,
}));

const output = z.object({
  stdout: z.string(), stderr: z.string(), exitCode: z.number(),
  truncated: z.boolean(), timedOut: z.boolean(), aborted: z.boolean(),
});

async function capture(stdout: Buffer[], stderr: Buffer[] = [], code = 0) {
  const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
  spawn.mockReturnValueOnce(child);
  const input = runShellTool.inputSchema.parse({ command: 'fixture' });
  const result = runShellTool.execute(input, { repoPath: process.cwd() });
  for (const chunk of stdout) child.stdout.emit('data', chunk);
  for (const chunk of stderr) child.stderr.emit('data', chunk);
  child.emit('close', code);
  const reply = await result;
  expect(reply.ok).toBe(code === 0);
  return output.parse(reply.data);
}

function split(text: string, size: number) {
  const data = Buffer.from(text);
  const chunks: Buffer[] = [];
  for (let i = 0; i < data.length; i += size) chunks.push(data.subarray(i, i + size));
  return chunks;
}

function clipped(source: string, limit: number) {
  const head = source.slice(0, Math.floor(limit * 0.35)).replace(/[\uD800-\uDBFF]$/, '');
  const tail = source.slice(-Math.floor(limit * 0.6)).replace(/^[\uDC00-\uDFFF]/, '');
  const skipped = Buffer.byteLength(source.slice(head.length, source.length - tail.length));
  return head + '\n\n... [' + skipped + ' UTF-8 bytes omitted] ...\n\n' + tail;
}

describe('run_shell stream capture', () => {
  it('keeps the actual end of long stdout and stderr, not the end of an early prefix', async () => {
    const stdout = 'build start\n' + 'a'.repeat(900_000) + '\nlast test failed';
    const stderr = 'warning\n' + 'b'.repeat(280_000) + '\nfinal error';
    const result = await capture(split(stdout, 4096), split(stderr, 256), 7);
    expect(result).toEqual({
      stdout: clipped(stdout, 24_000), stderr: clipped(stderr, 12_000), exitCode: 7,
      truncated: true, timedOut: false, aborted: false,
    });
  });

  it('retains exact-budget UTF-8 output even when characters cross read boundaries', async () => {
    const stdout = '中🌎'.repeat(8000);
    const stderr = '😺'.repeat(6000);
    expect(await capture(split(stdout, 13), split(stderr, 7))).toMatchObject({ stdout, stderr, truncated: false });
  });

  it.each([1, 113, 80_000])('clips on whole characters and counts omitted bytes (chunk %i)', async size => {
    const stderr = 'a'.repeat(4199) + '中'.repeat(47601) + '🌎' + '文'.repeat(7199);
    const source = stderr.slice(0, 4199) + '😺' + stderr.slice(4199);
    const result = await capture([Buffer.from('done')], split(source, size));
    expect(result).toMatchObject({ stdout: 'done', stderr: clipped(source, 12_000), truncated: true });
    expect(result.stderr.length).toBeLessThanOrEqual(12_000);
    expect(Buffer.from(result.stderr).toString()).toBe(result.stderr);
  });

  it('flushes the decoder on close and leaves the other stream untouched', async () => {
    const result = await capture([Buffer.from([0xe5, 0x90])]);
    expect(result).toMatchObject({ stdout: '\uFFFD', stderr: '', truncated: false });
  });
});
