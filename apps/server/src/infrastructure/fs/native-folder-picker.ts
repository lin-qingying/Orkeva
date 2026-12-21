import { execFile } from 'node:child_process';
import { constants } from 'node:fs';
import { access } from 'node:fs/promises';
import { posix, win32 } from 'node:path';

export type NativeFolderPickerResult =
  | { status: 'selected'; path: string }
  | { status: 'cancelled' | 'unavailable' | 'busy' | 'error' };

interface ProcessResult {
  code: number | string | null;
  stdout: string;
  stderr: string;
}

interface NativeProcessOptions {
  cwd: string;
  shell: false;
  windowsHide: true;
  encoding: 'utf8';
  timeout: number;
  killSignal: 'SIGKILL';
  maxBuffer: number;
}

interface NativeFolderPickerOptions {
  platform?: NodeJS.Platform;
  env?: NodeJS.ProcessEnv;
  isExecutable?: (executable: string) => Promise<boolean>;
  run?: (executable: string, args: string[], options: NativeProcessOptions) => Promise<ProcessResult>;
}

const cancelled = 'ORKEVA_PICKER_CANCELLED';
const unavailable = 'ORKEVA_PICKER_UNAVAILABLE';
const timeout = 120_000;
// WinForms FolderBrowserDialog on the in-box Windows PowerShell runtime.
const windowsScript = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  'if (-not [Environment]::UserInteractive) {',
  '  [Console]::Write("' + unavailable + '")',
  '  exit 0',
  '}',
  'Add-Type -AssemblyName System.Windows.Forms',
  '$dialog = [System.Windows.Forms.FolderBrowserDialog]::new()',
  '$owner = [System.Windows.Forms.Form]::new()',
  'try {',
  '  $dialog.ShowNewFolderButton = $false',
  '  $owner.ShowInTaskbar = $false',
  '  $owner.Opacity = 0',
  '  $owner.TopMost = $true',
  '  $owner.Show()',
  '  $result = $dialog.ShowDialog($owner)',
  '  if ($result -eq [System.Windows.Forms.DialogResult]::OK) {',
  '    [Console]::Write($dialog.SelectedPath)',
  '  } else {',
  '    [Console]::Write("' + cancelled + '")',
  '  }',
  '} finally {',
  '  $dialog.Dispose()',
  '  $owner.Dispose()',
  '}',
].join('\r\n');

const macScript = [
  'try',
  '  return POSIX path of (choose folder)',
  'on error number errorNumber',
  '  if errorNumber is -128 then return "' + cancelled + '"',
  '  error number errorNumber',
  'end try',
].join('\n');

const linuxPrograms = [
  { executable: '/usr/bin/zenity', args: ['--file-selection', '--directory'] },
  { executable: '/usr/bin/kdialog', args: ['--getexistingdirectory', '/'] },
];

interface NativeCommand {
  executable: string;
  args: string[];
}

function isLocalDisplay(env: NodeJS.ProcessEnv) {
  const x11 = /^(?:unix\/?)?:\d+(?:\.\d+)?$/.test(env.DISPLAY ?? '');
  const wayland = Boolean(env.WAYLAND_DISPLAY && (
    posix.isAbsolute(env.WAYLAND_DISPLAY) ||
    /^[\w.-]+$/.test(env.WAYLAND_DISPLAY) && env.XDG_RUNTIME_DIR && posix.isAbsolute(env.XDG_RUNTIME_DIR)
  ));
  return x11 || wayland;
}

async function selectCommand(
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv,
  isExecutable: NonNullable<NativeFolderPickerOptions['isExecutable']>,
): Promise<NativeCommand | undefined> {
  if (env.SSH_CONNECTION || env.SSH_CLIENT || env.SSH_TTY) return undefined;
  if (platform === 'win32') {
    const root = env.SystemRoot ?? env.SYSTEMROOT;
    if (!root || !/^[a-z]:\\/i.test(root) || /^services$/i.test(env.SESSIONNAME ?? '')) return undefined;
    const directories = root.slice(3).replace(/\\$/, '').split('\\');
    // The inherited Windows installation root must never select a device path,
    // drive-relative path, or a directory spelling Windows would silently trim.
    if (directories.some((part) => !part || /[<>:"/|?*\u0000-\u001f]/.test(part) || /[ .]$/.test(part))) {
      return undefined;
    }
    const executable = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    if (!await isExecutable(executable)) return undefined;
    return {
      executable, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
        Buffer.from(windowsScript, 'utf16le').toString('base64')],
    };
  }
  if (platform === 'darwin') {
    const executable = '/usr/bin/osascript';
    if (!await isExecutable(executable)) return undefined;
    return { executable, args: ['-s', 'h', '-e', macScript] };
  }
  if (platform === 'linux' && isLocalDisplay(env)) {
    for (const candidate of linuxPrograms) {
      if (await isExecutable(candidate.executable)) return candidate;
    }
  }
  return undefined;
}

async function canExecute(executable: string): Promise<boolean> {
  try {
    await access(executable, constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function executeNative(executable: string, args: string[], options: NativeProcessOptions): Promise<ProcessResult> {
  return new Promise((resolve) => {
    execFile(executable, args, options, (error, stdout, stderr) => {
      resolve({ code: error ? error.code ?? null : 0, stdout, stderr });
    });
  });
}

function classify(platform: NodeJS.Platform, result: ProcessResult): NativeFolderPickerResult {
  if (result.code === 'ENOENT' || result.code === 'EACCES') return { status: 'unavailable' };
  if (result.code !== 0) {
    if (platform === 'linux' && result.code === 1 && !result.stdout && !result.stderr.trim()) {
      return { status: 'cancelled' };
    }
    return { status: 'error' };
  }
  // Native PowerShell writes the value verbatim; osascript and Linux tools add a newline.
  const value = platform === 'win32' ? result.stdout : result.stdout.replace(/\n$/, '');
  if (value === cancelled) return { status: 'cancelled' };
  if (value === unavailable) return { status: 'unavailable' };
  const path = platform === 'win32' ?
    /^(?:[a-z]:[\\/]|\\\\[^?.\\][^\\]*\\[^\\]+(?:\\|$)|\\\\\?\\(?:[a-z]:\\|UNC\\[^\\]+\\[^\\]+(?:\\|$)))/i.test(value) :
    posix.isAbsolute(value);
  if (!path || value.includes('\0')) return { status: 'error' };
  return { status: 'selected', path: value };
}

/** One dialog per picker instance. Does not accept a command, path or any other client input. */
export function createNativeFolderPicker({
  platform = process.platform,
  env = process.env,
  isExecutable = canExecute,
  run = executeNative,
}: NativeFolderPickerOptions = {}): () => Promise<NativeFolderPickerResult> {
  let busy = false;
  return async () => {
    if (busy) return { status: 'busy' };
    busy = true;
    try {
      const command = await selectCommand(platform, env, isExecutable);
      if (!command) return { status: 'unavailable' };
      const paths = platform === 'win32' ? win32 : posix;
      return classify(platform, await run(command.executable, [...command.args], {
        cwd: paths.dirname(command.executable),
        shell: false,
        windowsHide: true,
        encoding: 'utf8',
        timeout,
        killSignal: 'SIGKILL',
        maxBuffer: 64 * 1024,
      }));
    } catch {
      return { status: 'error' };
    } finally {
      busy = false;
    }
  };
}
