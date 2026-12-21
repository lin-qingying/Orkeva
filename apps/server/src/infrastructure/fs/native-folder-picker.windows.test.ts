import { execFile } from 'node:child_process';
import { win32 } from 'node:path';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { WINDOWS_FOLDER_DIALOG_SOURCE } from './native-folder-picker.js';

const execute = promisify(execFile);

describe.skipIf(process.platform !== 'win32')('Windows Explorer folder picker interop', () => {
  it('compiles and verifies COM folder mode without displaying a window', async () => {
    const systemRoot = process.env.SystemRoot;
    if (!systemRoot) throw new Error('Windows runner does not define SystemRoot');
    const powershell = win32.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const script = [
      "$ErrorActionPreference = 'Stop'",
      "Add-Type -TypeDefinition @'",
      WINDOWS_FOLDER_DIALOG_SOURCE,
      "'@",
      '[OrkevaWindowsFolderDialog]::VerifyInterop()',
      "[Console]::Write('Folder dialog COM contract verified')",
    ].join('\r\n');
    const { stdout } = await execute(powershell, [
      '-NoLogo', '-NoProfile', '-NonInteractive', '-STA', '-EncodedCommand',
      Buffer.from(script, 'utf16le').toString('base64'),
    ], { shell: false, windowsHide: true, timeout: 25_000 });
    expect(stdout).toBe('Folder dialog COM contract verified');
  }, 30_000);
});
