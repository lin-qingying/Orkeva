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
// Windows SDK COM ABI. IFileDialog is flattened after IUnknown, with
// IModalWindow.Show first; the unused slots preserve the native method order.
// https://learn.microsoft.com/windows/win32/shell/common-file-dialog
// https://source.dot.net/System.Windows.Forms.Primitives/Generated/Basic.CompilerLog.Util/Basic.CompilerLog.Util.Impl.BasicGeneratedFilesAnalyzerReference/Windows.Win32.IFileDialog.g.cs.html
export const WINDOWS_FOLDER_DIALOG_SOURCE = String.raw`
using System;
using System.Runtime.InteropServices;

[ComImport]
[Guid("42F85136-DB7E-439C-85F1-E4075D135FC8")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IFileDialog
{
    [PreserveSig] int Show(IntPtr owner);
    [PreserveSig] int SetFileTypes(uint count, IntPtr filterSpecs);
    [PreserveSig] int SetFileTypeIndex(uint index);
    [PreserveSig] int GetFileTypeIndex(out uint index);
    [PreserveSig] int Advise(IntPtr events, out uint cookie);
    [PreserveSig] int Unadvise(uint cookie);
    [PreserveSig] int SetOptions(uint options);
    [PreserveSig] int GetOptions(out uint options);
    [PreserveSig] int SetDefaultFolder(IntPtr item);
    [PreserveSig] int SetFolder(IntPtr item);
    [PreserveSig] int GetFolder(out IntPtr item);
    [PreserveSig] int GetCurrentSelection(out IntPtr item);
    [PreserveSig] int SetFileName(IntPtr name);
    [PreserveSig] int GetFileName(out IntPtr name);
    [PreserveSig] int SetTitle(IntPtr title);
    [PreserveSig] int SetOkButtonLabel(IntPtr label);
    [PreserveSig] int SetFileNameLabel(IntPtr label);
    [PreserveSig] int GetResult([MarshalAs(UnmanagedType.Interface)] out IShellItem item);
    [PreserveSig] int AddPlace(IntPtr item, uint placement);
    [PreserveSig] int SetDefaultExtension(IntPtr extension);
    [PreserveSig] int Close(int hresult);
    [PreserveSig] int SetClientGuid(ref Guid guid);
    [PreserveSig] int ClearClientData();
    [PreserveSig] int SetFilter(IntPtr filter);
}

[ComImport]
[Guid("43826D1E-E718-42EE-BC55-A1E261C37BFE")]
[InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
interface IShellItem
{
    [PreserveSig] int BindToHandler(IntPtr context, ref Guid handler, ref Guid type, out IntPtr result);
    [PreserveSig] int GetParent(out IntPtr item);
    [PreserveSig] int GetDisplayName(uint kind, out IntPtr name);
    [PreserveSig] int GetAttributes(uint mask, out uint attributes);
    [PreserveSig] int Compare(IntPtr item, uint hint, out int order);
}

public static class OrkevaWindowsFolderDialog
{
    private static readonly Guid CLSID_FileOpenDialog = new Guid("DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7");
    private const uint FOS_NOCHANGEDIR = 0x00000008;
    private const uint FOS_PICKFOLDERS = 0x00000020;
    private const uint FOS_FORCEFILESYSTEM = 0x00000040;
    private const uint FOS_ALLOWMULTISELECT = 0x00000200;
    private const uint FOS_PATHMUSTEXIST = 0x00000800;
    private const uint FolderOptions = FOS_NOCHANGEDIR | FOS_PICKFOLDERS | FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST;
    private const uint SIGDN_FILESYSPATH = 0x80058000;
    private const int UserCancelled = unchecked((int)0x800704C7);

    private static object CreateDialog()
    {
        return Activator.CreateInstance(Type.GetTypeFromCLSID(CLSID_FileOpenDialog, true));
    }

    private static void Configure(IFileDialog dialog)
    {
        uint options;
        Marshal.ThrowExceptionForHR(dialog.GetOptions(out options));
        Marshal.ThrowExceptionForHR(dialog.SetOptions((options & ~FOS_ALLOWMULTISELECT) | FolderOptions));
    }

    // Windows CI smoke test: exercise activation and the option slots without opening a window.
    public static void VerifyInterop()
    {
        object instance = CreateDialog();
        try
        {
            var dialog = (IFileDialog)instance;
            Configure(dialog);
            uint options;
            Marshal.ThrowExceptionForHR(dialog.GetOptions(out options));
            if ((options & FolderOptions) != FolderOptions || (options & FOS_ALLOWMULTISELECT) != 0)
                throw new InvalidOperationException("Native folder dialog rejected its configuration.");
        }
        finally
        {
            Marshal.ReleaseComObject(instance);
        }
    }

    public static string Pick(IntPtr owner)
    {
        object instance = CreateDialog();
        IShellItem item = null;
        IntPtr nativePath = IntPtr.Zero;
        try
        {
            var dialog = (IFileDialog)instance;
            Configure(dialog);
            int status = dialog.Show(owner);
            if (status == UserCancelled) return null;
            Marshal.ThrowExceptionForHR(status);
            Marshal.ThrowExceptionForHR(dialog.GetResult(out item));
            Marshal.ThrowExceptionForHR(item.GetDisplayName(SIGDN_FILESYSPATH, out nativePath));
            var path = Marshal.PtrToStringUni(nativePath);
            if (String.IsNullOrEmpty(path))
                throw new InvalidOperationException("Native folder dialog returned no filesystem path.");
            return path;
        }
        finally
        {
            if (nativePath != IntPtr.Zero) Marshal.FreeCoTaskMem(nativePath);
            if (item != null) Marshal.ReleaseComObject(item);
            Marshal.ReleaseComObject(instance);
        }
    }
}
`;

const windowsScript = [
  '$ErrorActionPreference = "Stop"',
  '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)',
  'if (-not [Environment]::UserInteractive) {',
  '  [Console]::Write("' + unavailable + '")',
  '  exit 0',
  '}',
  "$source = @'",
  WINDOWS_FOLDER_DIALOG_SOURCE,
  "'@",
  'Add-Type -TypeDefinition $source -Language CSharp',
  // WinForms supplies only an owned window. The picker itself is always the Common Item Dialog.
  'Add-Type -AssemblyName System.Windows.Forms',
  '$owner = [System.Windows.Forms.Form]::new()',
  'try {',
  '  $owner.ShowInTaskbar = $false',
  '  $owner.Opacity = 0',
  '  $owner.TopMost = $true',
  '  $owner.Show()',
  '  $path = [OrkevaWindowsFolderDialog]::Pick($owner.Handle)',
  '  if ($null -eq $path) {',
  '    [Console]::Write("' + cancelled + '")',
  '  } else {',
  '    [Console]::Write($path)',
  '  }',
  '} finally {',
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
