import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { WorkspacePickerRequest, WorkspacePickerResponse } from '@orkeva/shared';
import { createNativeWorkspacePicker, runNativeWindowsDialog } from './native-workspace-picker.js';
import { windowsNativePickerScript } from './windows-native-picker-program.js';

const project = 'C:\\Local\\仓颉';
const selectedFile = project + '\\子目录\\笔记 📘.TAR.GZ';
const selectedFolder = 'D:\\项目 文件夹';
const exe = 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
const options = { platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, home: () => 'C:\\Users\\Local' } as const;
const cap = { action: 'capability' } as const;
const directory = { action: 'pick', mode: 'directory' } as const;
const file = { action: 'pick', mode: 'file', projectId: 'registered', extensions: ['.tar.gz'] } as const;
const err = (reason: Extract<WorkspacePickerResponse, { status: 'error' }>['reason']): WorkspacePickerResponse =>
  ({ status: 'error', reason });
const inspected = (request: WorkspacePickerRequest): WorkspacePickerResponse => !request.path ? err('invalid-path')
  : request.mode === 'directory' ? { status: 'selected', kind: 'directory', path: request.path }
    : { status: 'selected', kind: 'file', path: request.path, relativePath: '子目录/笔记 📘.TAR.GZ' };

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(finish => { resolve = finish; });
  return { promise, resolve };
}

describe('native workspace chooser', () => {
  it('is unavailable on other platforms without opening a helper or inspecting paths', async () => {
    const run = vi.fn();
    const inspect = vi.fn();
    const { choose } = createNativeWorkspacePicker({ ...options, platform: 'linux', run, inspect });
    await expect(choose(cap)).resolves.toEqual({ status: 'capability', available: false, reason: 'platform' });
    await expect(choose(directory)).resolves.toEqual({ status: 'error', reason: 'unavailable' });
    expect(run).not.toHaveBeenCalled();
    expect(inspect).not.toHaveBeenCalled();
  });

  it('coalesces capability calls briefly, then still requires the pick helper to verify interactivity', async () => {
    let clock = 1_000;
    const inspect = vi.fn(async request => inspected(request));
    const run = vi.fn(async (_exe, request) => request.action === 'capability'
      ? { status: 'available' as const } : { status: 'non-interactive' as const, diagnostic: 'session-inactive' as const });
    const { choose } = createNativeWorkspacePicker({ ...options, inspect, run, now: () => clock });
    await expect(Promise.all([choose(cap), choose(cap), choose(cap)]))
      .resolves.toEqual(Array(3).fill({ status: 'capability', available: true }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(inspect).not.toHaveBeenCalled();
    await expect(choose(directory)).resolves.toEqual({ status: 'error', reason: 'unavailable' });
    expect(run).toHaveBeenCalledTimes(2);
    clock = 5_001;
    await choose(cap);
    expect(run).toHaveBeenCalledTimes(3);
  });

  it('validates a scoped file start and exact Unicode result, returning only the project-relative file', async () => {
    const inspect = vi.fn(async (request: WorkspacePickerRequest, _scope?: string, _signal?: AbortSignal) => inspected(request));
    const run = vi.fn(async () => ({ status: 'selected' as const, path: selectedFile }));
    const { choose } = createNativeWorkspacePicker({ ...options, inspect, run });
    await expect(choose({ ...file, extensions: [...file.extensions, 'txt'] }, project))
      .resolves.toEqual({ status: 'selected', kind: 'file', relativePath: '子目录/笔记 📘.TAR.GZ' });
    expect(run).toHaveBeenCalledExactlyOnceWith(exe, {
      action: 'pick', mode: 'file', initialPath: project, filterPattern: '*.tar.gz;*.txt',
    }, expect.any(AbortSignal));
    expect(inspect.mock.calls.map(([request, scope]) => ({ request, scope }))).toEqual([
      { request: { action: 'select', mode: 'directory', path: project }, scope: project },
      { request: { action: 'select', mode: 'file', path: selectedFile, extensions: ['.tar.gz', 'txt'] }, scope: project },
    ]);
  });

  it('falls back from a stale hint only to vetted starts and never exposes a disallowed result or filter', async () => {
    const unavailableHint = 'D:\\Not available';
    const inspect = vi.fn(async (request: WorkspacePickerRequest, _scope?: string) =>
      request.path === unavailableHint || request.path === selectedFolder ? err('unsupported-location') : inspected(request));
    const run = vi.fn(async () => ({ status: 'selected' as const, path: selectedFolder }));
    const { choose } = createNativeWorkspacePicker({ ...options, inspect, run });
    await expect(choose({ ...file, extensions: ['txt;*.exe'] }, project)).resolves.toEqual({ status: 'error', reason: 'not-selectable' });
    expect(run).not.toHaveBeenCalled();
    await expect(choose({ ...directory, initialPath: unavailableHint })).resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
    expect(run).toHaveBeenLastCalledWith(exe, expect.objectContaining({ initialPath: options.home() }), expect.any(AbortSignal));
    await expect(choose({ ...file, extensions: [], initialPath: unavailableHint }, project))
      .resolves.toEqual({ status: 'error', reason: 'unsupported-location' });
    expect(run).toHaveBeenLastCalledWith(exe, expect.objectContaining({ initialPath: project }), expect.any(AbortSignal));
    expect(inspect.mock.calls.slice(-3).map(([request, scope]) => [request.path, scope]))
      .toEqual([[unavailableHint, project], [project, project], [selectedFolder, project]]);
  });

  it('does not start the native file dialog if no validated project folder remains', async () => {
    const inspect = vi.fn(async (_request: WorkspacePickerRequest, _scope?: string) => err('not-found'));
    const run = vi.fn();
    const { choose } = createNativeWorkspacePicker({ ...options, inspect, run });
    await expect(choose({ ...file, extensions: [], initialPath: project + '\\Removed' }, project))
      .resolves.toEqual({ status: 'error', reason: 'not-selectable' });
    expect(inspect.mock.calls.map(([request, scope]) => [request.path, scope]))
      .toEqual([[project + '\\Removed', project], [project, project]]);
    expect(run).not.toHaveBeenCalled();
  });

  it('starts directory mode in a verified local folder and returns a freshly checked exact Unicode path', async () => {
    const inspect = vi.fn(async (request: WorkspacePickerRequest) => request.path === options.home()
      ? err('unsupported-location') : inspected(request));
    const run = vi.fn(async () => ({ status: 'selected' as const, path: selectedFolder }));
    const { choose } = createNativeWorkspacePicker({ ...options, inspect, run });
    await expect(choose(directory)).resolves.toEqual({ status: 'selected', kind: 'directory', path: selectedFolder });
    expect(run).toHaveBeenCalledExactlyOnceWith(exe, expect.objectContaining({ initialPath: 'C:\\' }), expect.any(AbortSignal));
    expect(inspect.mock.calls.map(([request]) => request.path)).toEqual([options.home(), 'C:\\', selectedFolder]);
  });

  it('does not queue a second dialog, cancels on disconnect, and releases busy only after its helper stops', async () => {
    const inspect = vi.fn(async request => inspected(request));
    const entered = deferred<AbortSignal>();
    const stop = deferred<{ status: 'cancelled' }>();
    const run = vi.fn<typeof runNativeWindowsDialog>()
      .mockImplementationOnce((_exe, _payload, signal) => { entered.resolve(signal); return stop.promise; })
      .mockResolvedValueOnce({ status: 'cancelled' });
    const { choose, close } = createNativeWorkspacePicker({ ...options, inspect, run });
    const caller = new AbortController();
    const pending = choose(directory, undefined, caller.signal);
    const nativeSignal = await entered.promise;
    await expect(choose(directory)).resolves.toEqual({ status: 'error', reason: 'busy' });
    caller.abort();
    expect(nativeSignal.aborted).toBe(true);
    await expect(choose(directory)).resolves.toEqual({ status: 'error', reason: 'busy' });
    stop.resolve({ status: 'cancelled' });
    await expect(pending).resolves.toEqual({ status: 'cancelled' });
    await expect(choose(directory)).resolves.toEqual({ status: 'cancelled' });
    expect(inspect).toHaveBeenCalledTimes(2); // Start checks only. No fallback/result check after cancel.
    close();
    await expect(choose(directory)).resolves.toEqual({ status: 'cancelled' });
    expect(run).toHaveBeenCalledTimes(2);
  });
});

type MockChild = ReturnType<NonNullable<Parameters<typeof runNativeWindowsDialog>[3]>>;
function helper() {
  const stdin = new PassThrough();
  stdin.resume();
  const stdout = new PassThrough();
  const child = new EventEmitter();
  const kill = vi.fn(() => true); // Tests choose when the OS reports the child actually closed.
  return { child: Object.assign(child, { stdin, stdout, kill }) as unknown as MockChild, stdout, kill,
    close: (code = 0) => child.emit('close', code) };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('Windows native dialog process lifetime', () => {
  const pick = { action: 'pick', mode: 'directory', initialPath: project } as const;
  it('has a finite startup but no timeout once the actual modal starts, including Unicode framing', async () => {
    vi.useFakeTimers();
    const mock = helper();
    const result = runNativeWindowsDialog(exe, pick, new AbortController().signal, () => mock.child, 50);
    mock.stdout.write('{"status":"showing"}\r\n');
    await vi.advanceTimersByTimeAsync(90_000);
    expect(mock.kill).not.toHaveBeenCalled();
    const packet = Buffer.from(JSON.stringify({ status: 'selected', path: selectedFolder }) + '\r\n');
    mock.stdout.write(packet.subarray(0, 31));
    mock.stdout.write(packet.subarray(31));
    mock.close();
    await expect(result).resolves.toEqual({ status: 'selected', path: selectedFolder });
  });

  it('kills incomplete startup and aborted modal, with no partial or late path result', async () => {
    vi.useFakeTimers();
    const launch = helper();
    const startup = runNativeWindowsDialog(exe, pick, new AbortController().signal, () => launch.child, 50);
    await vi.advanceTimersByTimeAsync(51);
    expect(launch.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    launch.close(1);
    await expect(startup).resolves.toEqual({ status: 'unavailable' });

    const mock = helper(), caller = new AbortController();
    const result = runNativeWindowsDialog(exe, pick, caller.signal, () => mock.child, 50);
    mock.stdout.write('{"status":"showing"}\n');
    caller.abort();
    expect(mock.kill).toHaveBeenCalledExactlyOnceWith('SIGKILL');
    mock.close(1);
    await expect(result).resolves.toEqual({ status: 'cancelled' });
  });

  it('requires POSITIVELY shown startup before accepting selection and refuses overflow', async () => {
    for (const malformed of [JSON.stringify({ status: 'selected', path: selectedFolder }) + '\n', 'x'.repeat(70_000)]) {
      const mock = helper();
      const result = runNativeWindowsDialog(exe, pick, new AbortController().signal, () => mock.child);
      mock.stdout.write(malformed);
      expect(mock.kill).toHaveBeenCalledOnce();
      mock.close();
      await expect(result).resolves.toEqual({ status: 'unavailable' });
    }
  });

  it('keeps only bounded denial codes in private diagnostics, with no arbitrary helper output logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const capability = helper();
    const first = runNativeWindowsDialog(exe, cap, new AbortController().signal, () => capability.child);
    capability.stdout.write('{"status":"non-interactive","diagnostic":"principal-mismatch"}\n');
    capability.close();
    await expect(first).resolves.toEqual({ status: 'non-interactive', diagnostic: 'principal-mismatch' });
    expect(warn).toHaveBeenCalledExactlyOnceWith('[orkeva:native-picker] Interactive desktop denied (capability:principal-mismatch)');

    const malformed = helper();
    const second = runNativeWindowsDialog(exe, pick, new AbortController().signal, () => malformed.child);
    malformed.stdout.write('{"status":"non-interactive","diagnostic":"unrecognized private data"}\n');
    expect(malformed.kill).toHaveBeenCalledOnce();
    malformed.close();
    await expect(second).resolves.toEqual({ status: 'unavailable' });
    expect(warn).toHaveBeenCalledOnce();
  });

  it('attests the actual active session, desktop and qualified logged-on user both before capability and Show', () => {
    for (const check of [
      'Environment.UserInteractive', 'ApartmentState.STA', 'session <= 0', 'WTSConnectState',
      '!= WTSActive', 'ObjectName(GetProcessWindowStation()), "WinSta0"',
      'ObjectName(GetThreadDesktop(GetCurrentThreadId()))', 'String.Equals(current, "Default"',
      'OpenInputDesktop(0, false, DESKTOP_READOBJECTS)', 'String.Equals(ObjectName(input), current',
      'CloseDesktop(input)', 'SessionName(session, WTSUserName)', 'SessionName(session, WTSDomainName)',
      'new NTAccount(domain, user).Translate(typeof(SecurityIdentifier))',
      'identity.User.Equals(expected)', 'denial = InteractiveDenial();',
      '[OrkevaWindowsNativePicker]::InteractiveDenial()',
    ]) expect(windowsNativePickerScript).toContain(check);
    expect(windowsNativePickerScript).not.toMatch(/UOI_USER_SID|UOI_IO|GetForegroundWindow|SetForegroundWindow/);
  });

  it('uses the ownerless native COM path, not a window probe, and fits Windows argument limits', () => {
    expect(windowsNativePickerScript).toContain('dialog.Show(IntPtr.Zero)');
    expect(windowsNativePickerScript).not.toMatch(/GetForegroundWindow|SetForegroundWindow|TopMost|FolderBrowserDialog/);
    expect(Buffer.from(windowsNativePickerScript, 'utf16le').toString('base64').length).toBeLessThan(31_000);
  });
});
