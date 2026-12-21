import { spawn, type ChildProcessByStdio } from 'node:child_process';
import { homedir } from 'node:os';
import { win32 } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import {
  WorkspaceNativePickerRequestSchema, WorkspaceNativePickerResponseSchema,
  type WorkspaceNativePickerRequest, type WorkspaceNativePickerResponse,
  type WorkspacePickerRequest, type WorkspacePickerResponse,
} from '@orkeva/shared';
import { windowsNativePickerScript } from './windows-native-picker-program.js';
import { pickWorkspacePath } from './workspace-picker.js';

export type NativeWorkspacePicker = (
  request: WorkspaceNativePickerRequest, projectRoot?: string, signal?: AbortSignal,
) => Promise<WorkspaceNativePickerResponse>;

type Capability = Extract<WorkspaceNativePickerResponse, { status: 'capability' }>;
type ErrorResponse = Extract<WorkspaceNativePickerResponse, { status: 'error' }>;
type WireRequest = { action: 'capability' } | {
  action: 'pick'; mode: 'directory' | 'file'; initialPath: string; filterPattern?: string;
};
type WireResult =
  | { status: 'selected'; path: string }
  | { status: 'available' | 'unavailable' | 'cancelled' }
  | { status: 'non-interactive'; diagnostic: NativeDenial };

const nativeDenials = [
  'user-interactive', 'apartment', 'session-zero', 'session-query', 'session-inactive',
  'window-station', 'thread-desktop', 'input-desktop-access', 'input-desktop',
  'session-user', 'session-domain', 'principal-mismatch', 'principal-resolution',
] as const;
type NativeDenial = (typeof nativeDenials)[number];
const loggedDenials = new Set<string>();
function isNativeDenial(value: unknown): value is NativeDenial {
  return typeof value === 'string' && (nativeDenials as readonly string[]).includes(value);
}
function logNativeDenial(action: WireRequest['action'], diagnostic: NativeDenial) {
  const key = action + ':' + diagnostic;
  if (loggedDenials.has(key)) return;
  loggedDenials.add(key);
  console.warn('[orkeva:native-picker] Interactive desktop denied (' + key + ')');
}

type NativeChild = ChildProcessByStdio<Writable, Readable, null>;
type Launch = () => NativeChild;
type Inspect = (request: WorkspacePickerRequest, projectRoot?: string, signal?: AbortSignal) => Promise<WorkspacePickerResponse>;
type Run = (executable: string, request: WireRequest, signal: AbortSignal) => Promise<WireResult>;
const unavailable = { status: 'unavailable' } as const;
const cancelled = { status: 'cancelled' } as const;
const MAX_PROTOCOL_BYTES = 64 * 1024;
const CAPABILITY_TTL = 4_000;
const STARTUP_LIMIT = 15_000;

function systemPowerShell(env: NodeJS.ProcessEnv): string | undefined {
  const root = env.SystemRoot ?? env.SYSTEMROOT ?? '';
  if (root.length > 1024 || !/^[a-z]:\\[^\\]/i.test(root) ||
      /[<>:"|?*\u0000-\u001f]/.test(root.slice(2)) ||
      root.split(/[\\/]/).some(segment => segment === '.' || segment === '..')) return undefined;
  return win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
}

function launchWindowsDialog(executable: string): NativeChild {
  // No path, extension, project ID, or untrusted string becomes an argument.
  return spawn(executable, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
    Buffer.from(windowsNativePickerScript, 'utf16le').toString('base64'),
  ], { cwd: win32.dirname(executable), windowsHide: true, shell: false, stdio: ['pipe', 'pipe', 'ignore'] });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Wait for a bounded trustworthy startup, then allow as long as the user needs in the actual modal. */
export function runNativeWindowsDialog(
  executable: string, request: WireRequest, signal: AbortSignal,
  launch: Launch = () => launchWindowsDialog(executable), startupLimit = STARTUP_LIMIT,
): Promise<WireResult> {
  if (signal.aborted) return Promise.resolve(cancelled);
  let child: NativeChild;
  try { child = launch(); }
  catch { return Promise.resolve(unavailable); }

  return new Promise(resolve => {
    const frame: Buffer[] = [];
    let bytes = 0;
    let showing = false;
    let terminal: WireResult | undefined;
    let stopped: WireResult | undefined;
    let ended = false;
    let timer: NodeJS.Timeout | undefined = setTimeout(() => stop(unavailable), startupLimit);

    function stop(outcome: WireResult) {
      if (ended || stopped) return;
      stopped = outcome;
      clearTimeout(timer);
      child.stdin.destroy();
      child.stdout.destroy();
      child.kill('SIGKILL');
      // Preserve the busy latch until 'close' confirms our helper is gone.
    }
    const abort = () => stop(cancelled);
    const failed = () => stop(unavailable);

    child.once('error', failed);
    child.stdin.on('error', failed);
    child.stdout.on('error', failed);
    child.once('close', code => {
      ended = true;
      clearTimeout(timer);
      signal.removeEventListener('abort', abort);
      const result = stopped ?? (signal.aborted ? cancelled : code === 0 && frame.length === 0 ? terminal ?? unavailable : unavailable);
      if (result.status === 'non-interactive') logNativeDenial(request.action, result.diagnostic);
      resolve(result);
    });
    child.stdout.on('data', (chunk: Buffer) => {
      if (stopped) return;
      bytes += chunk.length;
      if (bytes > MAX_PROTOCOL_BYTES) { failed(); return; }
      let offset = 0;
      while (offset < chunk.length) {
        const eol = chunk.indexOf(10, offset);
        const end = eol === -1 ? chunk.length : eol;
        if (end > offset) frame.push(chunk.subarray(offset, end));
        if (eol < 0) return;
        try {
          const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(frame));
          frame.length = 0;
          const value: unknown = JSON.parse(text);
          if (!isRecord(value) || terminal) { failed(); return; }
          const keys = Object.keys(value).length;
          if (request.action === 'pick' && value.status === 'showing' && keys === 1 && !showing) {
            showing = true;
            clearTimeout(timer);
          } else if (value.status === 'selected' && keys === 2 && showing && typeof value.path === 'string' &&
            value.path.length > 0 && value.path.length <= 4096 && !/[\u0000-\u001f\ud800-\udfff]/u.test(value.path)) {
            terminal = { status: 'selected', path: value.path };
          } else if (!showing && keys === 2 && value.status === 'non-interactive' && isNativeDenial(value.diagnostic)) {
            terminal = { status: 'non-interactive', diagnostic: value.diagnostic };
          } else if (keys === 1 && (value.status === 'unavailable' ||
            request.action === 'capability' && value.status === 'available' ||
            showing && value.status === 'cancelled')) {
            terminal = { status: value.status };
          } else { failed(); return; }
          if (terminal) {
            // A terminal reply is emitted after COM cleanup. Bound only the
            // child exit handshake; this does not time out an open dialog.
            clearTimeout(timer);
            timer = setTimeout(failed, 3_000);
          }
          offset = end + 1;
        } catch { failed(); return; }
      }
    });

    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
    else child.stdin.end(JSON.stringify(request), 'utf8');
  });
}

function pickerError(response: WorkspacePickerResponse): ErrorResponse {
  if (response.status !== 'error') return { status: 'error', reason: 'not-selectable' };
  switch (response.reason) {
    case 'permission': return { status: 'error', reason: 'permission' };
    case 'unsupported-location':
    case 'invalid-path': return { status: 'error', reason: 'unsupported-location' };
    case 'unavailable': return { status: 'error', reason: 'unavailable' };
    default: return { status: 'error', reason: 'not-selectable' };
  }
}

function untilAbort<T>(pending: Promise<T>, signal: AbortSignal, fallback: T): Promise<T> {
  if (signal.aborted) return Promise.resolve(fallback);
  return new Promise((resolve, reject) => {
    const aborted = () => resolve(fallback);
    signal.addEventListener('abort', aborted, { once: true });
    void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
  });
}

type Options = {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  inspect?: Inspect;
  run?: Run;
  home?: () => string;
  now?: () => number;
};

export function createNativeWorkspacePicker({
  platform = process.platform, env = process.env, inspect = pickWorkspacePath,
  run = runNativeWindowsDialog, home = homedir, now = Date.now,
}: Options = {}): { choose: NativeWorkspacePicker; close(): void } {
  const lifetime = new AbortController();
  let busy = false;
  let probe: Promise<Capability> | undefined;
  let cached: { expires: number; value: Capability } | undefined;
  const missing: Capability = { status: 'capability', available: false, reason: 'unavailable' };
  const capability = (exe: string): Promise<Capability> => {
    if (cached && cached.expires > now()) return Promise.resolve(cached.value);
    if (!probe) {
      probe = run(exe, { action: 'capability' }, lifetime.signal).then((result): Capability =>
        result.status === 'available' ? { status: 'capability', available: true }
          : result.status === 'non-interactive' ? { status: 'capability', available: false, reason: 'non-interactive' }
          : missing, () => missing).then(value => {
        if (!lifetime.signal.aborted) cached = { expires: now() + CAPABILITY_TTL, value };
        return value;
      }).finally(() => { probe = undefined; });
    }
    return probe;
  };

  const choose: NativeWorkspacePicker = async (request, projectRoot, requestSignal) => {
    const signal = requestSignal ? AbortSignal.any([lifetime.signal, requestSignal]) : lifetime.signal;
    const parsed = WorkspaceNativePickerRequestSchema.safeParse(request);
    if (!parsed.success) return { status: 'error', reason: 'not-selectable' };
    request = parsed.data;
    const executable = platform === 'win32' ? systemPowerShell(env) : undefined;
    if (request.action === 'capability') {
      if (platform !== 'win32') return { status: 'capability', available: false, reason: 'platform' };
      return executable && !signal.aborted ? untilAbort(capability(executable), signal, missing) : missing;
    }
    if (signal.aborted) return cancelled;
    if (!executable) return { status: 'error', reason: 'unavailable' };
    if (busy) return { status: 'error', reason: 'busy' };
    if (request.mode === 'file' && !projectRoot) return { status: 'error', reason: 'not-selectable' };
    busy = true;
    try {
      const scope = request.mode === 'file' ? projectRoot : undefined;
      const verifyStart = (path: string) => inspect({ action: 'select', mode: 'directory', path }, scope, signal);
      // A stale initial path is only a hint. Never let Shell restore an
      // unvetted last location, or let file mode fall back outside its project.
      const candidates = new Set([request.initialPath, ...(scope ? [scope] : [home(), win32.parse(executable).root])]);
      let start: WorkspacePickerResponse = { status: 'error', reason: 'not-selectable' };
      for (const candidate of candidates) {
        if (!candidate || signal.aborted) continue;
        start = await verifyStart(candidate);
        if (start.status === 'selected' && start.kind === 'directory') break;
      }
      if (signal.aborted) return cancelled;
      if (start.status !== 'selected' || start.kind !== 'directory') return pickerError(start);

      const extensions = request.mode === 'file' ? request.extensions : undefined;
      const filterPattern = extensions?.length
        ? extensions.map(extension => '*.' + extension.replace(/^\./, '')).join(';') : undefined;
      const native = await run(executable, {
        action: 'pick', mode: request.mode, initialPath: start.path, filterPattern,
      }, signal);
      if (signal.aborted || native.status === 'cancelled') return cancelled;
      if (native.status !== 'selected') return { status: 'error', reason: 'unavailable' };

      // Native navigation is the user's system UI, not a sandbox. Revalidate
      // the final item with the same fixed-drive/reparse and project rules as
      // the built-in picker before exposing any result to the browser.
      const fresh = await inspect({ action: 'select', mode: request.mode,
        path: native.path, extensions }, scope, signal);
      if (signal.aborted) return cancelled;
      if (fresh.status !== 'selected' || fresh.kind !== request.mode) return pickerError(fresh);
      const safe = WorkspaceNativePickerResponseSchema.safeParse(fresh.kind === 'directory'
        ? { status: 'selected', kind: 'directory', path: fresh.path }
        : { status: 'selected', kind: 'file', relativePath: fresh.relativePath });
      return safe.success ? safe.data : { status: 'error', reason: 'not-selectable' };
    } catch {
      return signal.aborted ? cancelled : { status: 'error', reason: 'unavailable' };
    } finally {
      busy = false;
    }
  };
  return { choose, close: () => lifetime.abort() };
}

const native = createNativeWorkspacePicker();
export const nativeWorkspacePicker = native.choose;
export const closeNativeWorkspacePicker = native.close;
