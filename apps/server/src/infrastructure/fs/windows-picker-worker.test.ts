import { spawn } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { WindowsPickerWorker } from './windows-picker-worker.js';

const script = [
  "const readline = require('node:readline');",
  "const emit = value => process.stdout.write(JSON.stringify(value) + '\\r\\n');",
  "emit({ready:true});",
  "readline.createInterface({input:process.stdin}).on('line', line => {",
  "  const {id,payload} = JSON.parse(line);",
  "  if (payload.kind === 'hang') return;",
  "  if (payload.kind === 'exit') return process.exit(1);",
  "  if (payload.kind === 'oversize') return process.stdout.write('x'.repeat(4096));",
  "  if (payload.kind === 'wrong-id') return emit({id:id+1, body:'other'});",
  "  if (payload.kind === 'invalid') return emit({id, body:['unexpected']});",
  "  if (payload.kind === 'slow') return setTimeout(() => emit({id, body:payload.text}), 80);",
  "  if (payload.kind === 'bytes') {", // force JSON/Unicode to straddle pipe chunks
  "    const data=Buffer.from(JSON.stringify({id,body:payload.text})+'\\r\\n');",
  "    process.stdout.write(data.subarray(0,data.length-5));",
  "    return setTimeout(() => process.stdout.write(data.subarray(data.length-5)),30);",
  "  }",
  "  emit({id,body:payload.text});",
  "});",
].join('\n');

const workers: Array<WindowsPickerWorker<string>> = [];
function fixture(options?: ConstructorParameters<typeof WindowsPickerWorker<string>>[2], source = script) {
  let starts = 0;
  const worker = new WindowsPickerWorker(
    () => {
      starts++;
      return spawn(process.execPath, ['-e', source], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    }, (value): value is string => typeof value === 'string', options,
  );
  workers.push(worker);
  return { worker, starts: () => starts };
}
afterEach(() => {
  for (const worker of workers.splice(0)) worker.close();
});

describe('Windows file picker worker framing (local child process)', () => {
  it('keeps one worker for serial filesystem operations and preserves split UTF-8 and newline data', async () => {
    const { worker, starts } = fixture();
    const pid = await worker.warm();
    expect(pid).toBeGreaterThan(0);
    expect(await Promise.all([
      worker.request({ text: 'C:\\one' }),
      worker.request({ kind: 'bytes', text: '有换行\n🙂' }),
      worker.request({ text: 'C:\\different-folder' }),
    ])).toEqual(['C:\\one', '有换行\n🙂', 'C:\\different-folder']);
    expect(await worker.warm()).toBe(pid);
    expect(starts()).toBe(1);
  });

  it('drops queued cancellation and drains a canceled active reply before the next request', async () => {
    const { worker, starts } = fixture();
    await worker.warm();
    const active = new AbortController();
    const queued = new AbortController();
    const first = worker.request({ kind: 'slow', text: 'old' }, active.signal);
    const second = worker.request({ kind: 'exit' }, queued.signal);
    const next = worker.request({ text: 'new' });
    active.abort();
    queued.abort();
    await expect(first).rejects.toThrow('unavailable');
    await expect(second).rejects.toThrow('unavailable');
    await expect(next).resolves.toBe('new');
    expect(starts()).toBe(1);
  });

  it.each(['exit', 'wrong-id', 'invalid', 'oversize'])('fails closed and restarts after %s', async kind => {
    const { worker, starts } = fixture({ maxResponseBytes: 256 });
    await worker.warm();
    const bad = worker.request({ kind });
    const pending = worker.request({ text: 'must not receive an ambiguous reply' });
    await expect(bad).rejects.toThrow('unavailable');
    await expect(pending).rejects.toThrow('unavailable');
    await expect(worker.request({ text: 'fresh worker' })).resolves.toBe('fresh worker');
    expect(starts()).toBe(2);
  });

  it('caps queued work, stops an active request at its deadline, and permits a later request', async () => {
    const { worker, starts } = fixture({ timeoutMs: 1_000, maxPending: 1 });
    await worker.warm();
    const hung = worker.request({ kind: 'hang' });
    await expect(worker.request({ text: 'overflow' })).rejects.toThrow('unavailable');
    await expect(hung).rejects.toThrow('unavailable');
    await expect(worker.request({ text: 'healthy' })).resolves.toBe('healthy');
    expect(starts()).toBe(2);
  });

  it('cleans up when closed before readiness, including outstanding requests', async () => {
    const { worker } = fixture(undefined, 'process.stdin.resume();');
    const warm = worker.warm();
    const pending = worker.request({ text: 'never sent' });
    worker.close();
    await expect(warm).rejects.toThrow('unavailable');
    await expect(pending).rejects.toThrow('unavailable');
  });
});
