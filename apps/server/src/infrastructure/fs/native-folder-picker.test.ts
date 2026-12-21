import { describe, expect, it, vi } from 'vitest';
import { createNativeFolderPicker, WINDOWS_FOLDER_DIALOG_SOURCE } from './native-folder-picker.js';

const result = (stdout = '', code: number | string | null = 0, stderr = '') => ({ code, stdout, stderr });
const executable = async () => true;
const winEnv = { SystemRoot: 'D:\\Windows', SESSIONNAME: 'Console' };
const unixEnv = { DISPLAY: ':0' };

describe('native folder picker', () => {
  it('invokes only the system PowerShell STA script and returns Unicode Windows paths verbatim', async () => {
    const path = 'C:\\Work\\中文 项目 & data';
    const run = vi.fn().mockResolvedValue(result(path));
    const pick = createNativeFolderPicker({ platform: 'win32', env: winEnv, isExecutable: executable, run });
    await expect(pick()).resolves.toEqual({ status: 'selected', path });
    const [file, args, options] = run.mock.calls[0]!;
    expect(file).toBe('D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
    expect(args.slice(0, -1)).toEqual(['-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand']);
    const script = Buffer.from(args.at(-1), 'base64').toString('utf16le');
    expect(script).toContain('[Environment]::UserInteractive');
    expect(script).toContain('[Console]::OutputEncoding');
    expect(script).toContain(WINDOWS_FOLDER_DIALOG_SOURCE);
    expect(script).toContain('Add-Type -TypeDefinition $source -Language CSharp');
    expect(script).toContain('[OrkevaWindowsFolderDialog]::Pick($owner.Handle)');
    expect(script).not.toMatch(/FolderBrowserDialog|SHBrowseForFolder/);
    expect(args.at(-1).length).toBeLessThan(30_000);
    expect(script).not.toContain(path);
    expect(options).toMatchObject({ shell: false, encoding: 'utf8', windowsHide: true, timeout: 120_000, maxBuffer: 65_536 });
  });

  it('keeps the Common Item Dialog and shell item COM vtables aligned with the Windows SDK', () => {
    const comMethods = (name: string) => {
      const declaration = WINDOWS_FOLDER_DIALOG_SOURCE.split('interface ' + name + '\n')[1]?.split('}')[0] ?? '';
      return [...declaration.matchAll(/\[PreserveSig\] int (\w+)\(/g)].map(match => match[1]);
    };
    expect(comMethods('IFileDialog')).toEqual([
      'Show', 'SetFileTypes', 'SetFileTypeIndex', 'GetFileTypeIndex', 'Advise', 'Unadvise',
      'SetOptions', 'GetOptions', 'SetDefaultFolder', 'SetFolder', 'GetFolder', 'GetCurrentSelection',
      'SetFileName', 'GetFileName', 'SetTitle', 'SetOkButtonLabel', 'SetFileNameLabel', 'GetResult',
      'AddPlace', 'SetDefaultExtension', 'Close', 'SetClientGuid', 'ClearClientData', 'SetFilter',
    ]);
    expect(comMethods('IShellItem')).toEqual(['BindToHandler', 'GetParent', 'GetDisplayName', 'GetAttributes', 'Compare']);
    expect(WINDOWS_FOLDER_DIALOG_SOURCE).toContain('DC1C5A9C-E88A-4DDE-A5A1-60F82A20AEF7');
    expect(WINDOWS_FOLDER_DIALOG_SOURCE).toContain('FOS_PICKFOLDERS = 0x00000020');
    expect(WINDOWS_FOLDER_DIALOG_SOURCE).toContain('FOS_FORCEFILESYSTEM = 0x00000040');
    expect(WINDOWS_FOLDER_DIALOG_SOURCE).toContain('FOS_PATHMUSTEXIST = 0x00000800');
    expect(WINDOWS_FOLDER_DIALOG_SOURCE).toContain('SIGDN_FILESYSPATH = 0x80058000');
    expect(WINDOWS_FOLDER_DIALOG_SOURCE).toContain('0x800704C7');
    expect(WINDOWS_FOLDER_DIALOG_SOURCE).toContain('Marshal.FreeCoTaskMem(nativePath)');
  });

  it('never launches a legacy dialog after a COM failure', async () => {
    const run = vi.fn().mockResolvedValue(result('', 1, 'COM failure'));
    const pick = createNativeFolderPicker({ platform: 'win32', env: winEnv, isExecutable: executable, run });
    await expect(pick()).resolves.toEqual({ status: 'error' });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('returns platform-correct absolute paths including UNC, and rejects relative or null paths', async () => {
    const run = vi.fn().mockResolvedValueOnce(result('\\\\host\\share\\folder'))
      .mockResolvedValueOnce(result('C:relative')).mockResolvedValueOnce(result('\\rooted'))
      .mockResolvedValueOnce(result('C:\\folder\0suffix')).mockResolvedValueOnce(result('\\\\.\\pipe\\foo'));
    const pick = createNativeFolderPicker({ platform: 'win32', env: winEnv, isExecutable: executable, run });
    await expect(pick()).resolves.toEqual({ status: 'selected', path: '\\\\host\\share\\folder' });
    for (let i = 0; i < 4; i++) await expect(pick()).resolves.toEqual({ status: 'error' });
  });

  it('handles explicit macOS cancellation using the fixed Standard Additions command', async () => {
    const run = vi.fn().mockResolvedValueOnce(result('ORKEVA_PICKER_CANCELLED\n'))
      .mockResolvedValueOnce(result('/Users/test/中文 spaced /\n'));
    const pick = createNativeFolderPicker({ platform: 'darwin', env: {}, isExecutable: executable, run });
    await expect(pick()).resolves.toEqual({ status: 'cancelled' });
    await expect(pick()).resolves.toEqual({ status: 'selected', path: '/Users/test/中文 spaced /' });
    expect(run.mock.calls[0]?.[0]).toBe('/usr/bin/osascript');
    expect(run.mock.calls[0]?.[1]).toEqual(['-s', 'h', '-e', expect.stringContaining('errorNumber is -128')]);
    expect(run.mock.calls[0]?.[1][3]).toContain('choose folder');
  });

  it('falls back from missing Zenity to an installed KDialog without consulting PATH', async () => {
    const run = vi.fn().mockResolvedValue(result('/tmp/native-page \n'));
    const isExecutable = vi.fn(async (file: string) => file === '/usr/bin/kdialog');
    const pick = createNativeFolderPicker({
      platform: 'linux', env: { WAYLAND_DISPLAY: 'wayland-0', XDG_RUNTIME_DIR: '/run/user/42', PATH: '/custom' },
      isExecutable, run,
    });
    await expect(pick()).resolves.toEqual({ status: 'selected', path: '/tmp/native-page ' });
    expect(isExecutable.mock.calls).toEqual([['/usr/bin/zenity'], ['/usr/bin/kdialog']]);
    expect(run).toHaveBeenCalledWith('/usr/bin/kdialog', ['--getexistingdirectory', '/'], expect.objectContaining({ shell: false }));
  });

  it('distinguishes cancellation, missing picker, generic failure and Linux display failure', async () => {
    const run = vi.fn().mockResolvedValueOnce(result('', 1))
      .mockResolvedValueOnce(result('', 1, 'Gtk-WARNING **: cannot open display'))
      .mockResolvedValueOnce(result('', 'ENOENT', 'secret stderr'))
      .mockResolvedValueOnce(result('', null, 'runtime terminated'));
    const pick = createNativeFolderPicker({ platform: 'linux', env: unixEnv, isExecutable: executable, run });
    await expect(pick()).resolves.toEqual({ status: 'cancelled' });
    await expect(pick()).resolves.toEqual({ status: 'error' });
    await expect(pick()).resolves.toEqual({ status: 'unavailable' });
    await expect(pick()).resolves.toEqual({ status: 'error' });
  });

  it('returns unavailable without execution for headless, remote, unsupported, and Windows service sessions', async () => {
    const run = vi.fn();
    const isExecutable = vi.fn(executable);
    for (const [platform, env] of [
      ['linux', {}],
      ['linux', { DISPLAY: 'remote.example:0' }],
      ['linux', { WAYLAND_DISPLAY: 'wayland-0' }],
      ['linux', { DISPLAY: ':0', SSH_CONNECTION: 'local remote' }],
      ['win32', { SystemRoot: 'Windows' }],
      ['win32', { SystemRoot: 'C:\\Windows/../untrusted' }],
      ['win32', { SystemRoot: 'C:\\Windows\\.. \\untrusted' }],
      ['win32', { ...winEnv, SESSIONNAME: 'Services' }],
      ['darwin', { SSH_TTY: '/dev/ttys1' }],
      ['freebsd', unixEnv],
    ] as const) {
      const pick = createNativeFolderPicker({ platform, env, isExecutable, run });
      await expect(pick()).resolves.toEqual({ status: 'unavailable' });
    }
    expect(isExecutable).not.toHaveBeenCalled();
    expect(run).not.toHaveBeenCalled();
  });

  it('recognizes explicit Windows cancellation and noninteractive guard outputs', async () => {
    const run = vi.fn().mockResolvedValueOnce(result('ORKEVA_PICKER_CANCELLED'))
      .mockResolvedValueOnce(result('ORKEVA_PICKER_UNAVAILABLE'));
    const pick = createNativeFolderPicker({ platform: 'win32', env: winEnv, isExecutable: executable, run });
    await expect(pick()).resolves.toEqual({ status: 'cancelled' });
    await expect(pick()).resolves.toEqual({ status: 'unavailable' });
  });

  it('allows one picker at a time and releases its lock even after an exception', async () => {
    let rejectFirst!: (error: Error) => void;
    const run = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockResolvedValueOnce(result('/tmp/folder\n'));
    const pick = createNativeFolderPicker({ platform: 'linux', env: unixEnv, isExecutable: executable, run });
    const first = pick();
    await expect(pick()).resolves.toEqual({ status: 'busy' });
    rejectFirst(new Error('private helper error'));
    await expect(first).resolves.toEqual({ status: 'error' });
    await expect(pick()).resolves.toEqual({ status: 'selected', path: '/tmp/folder' });
    expect(run).toHaveBeenCalledTimes(2);
  });
});
