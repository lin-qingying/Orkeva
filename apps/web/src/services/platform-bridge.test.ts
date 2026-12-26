import { describe, expect, it, vi } from 'vitest';
import { externalIdeUri, platformBridge } from './platform-bridge';

describe('external editor file URI', () => {
  it.each([
    ['/work/Design #2/synthetic folder', '/work/Design%20%232/synthetic%20folder', '/work/Design #2/synthetic folder'],
    ['/work/普通 ? 100%/%2F%23', '/work/%E6%99%AE%E9%80%9A%20%3F%20100%25/%252F%2523', '/work/普通 ? 100%/%2F%23'],
    ['/work/literal:19:4', '/work/literal%3A19%3A4', '/work/literal:19:4'],
    ['/work/a\\b /', '/work/a%5Cb%20/', '/work/a\\b /'],
    ['/work/plain', '/work/plain', '/work/plain'],
    ['/', '/', '/'],
    ['C:\\Work\\设计 #2\\100%', '/C:/Work/%E8%AE%BE%E8%AE%A1%20%232/100%25', '/C:/Work/设计 #2/100%'],
    ['d:/Work/plain', '/d:/Work/plain', '/d:/Work/plain'],
    ['C:\\', '/C:/', '/C:/'],
    ['\\\\server\\share\\设计 #2\\100%', '//server/share/%E8%AE%BE%E8%AE%A1%20%232/100%25', '//server/share/设计 #2/100%'],
    ['//server/share/plain', '//server/share/plain', '//server/share/plain'],
    ['\\\\?\\C:\\Long #2', '//%3F/C%3A/Long%20%232', '//?/C:/Long #2'],
    ['\\\\?\\UNC\\server\\share\\Long #2', '//%3F/UNC/server/share/Long%20%232', '//?/UNC/server/share/Long #2'],
  ])('encodes the structure of %s without making path data part of the URI syntax', (path, encoded, decoded) => {
    for (const editor of ['vscode', 'cursor'] as const) {
      const uri = externalIdeUri(path, editor);
      expect(uri).toBe(`${editor}://file${encoded}`);
      const parsed = new URL(uri!);
      expect(parsed.protocol).toBe(editor + ':');
      expect(parsed.host).toBe('file');
      expect(parsed.username).toBe('');
      expect(parsed.password).toBe('');
      expect(parsed.search).toBe('');
      expect(parsed.hash).toBe('');
      expect(decodeURIComponent(parsed.pathname)).toBe(decoded);
    }
  });

  it.each(['relative', 'C:relative', 'https://example.invalid/file', '', '/a\0b', '/\ud800'])(
    'does not dispatch an unsupported path %s', path => expect(externalIdeUri(path)).toBeNull());

  it('dispatches only allowlisted editor schemes, with existing noopener behavior', () => {
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    try {
      platformBridge.openInExternalIde('/ordinary');
      platformBridge.openInExternalIde('/work/Project #2', 'cursor');
      platformBridge.openInExternalIde('/work/Project #2', 'https' as 'vscode');
      platformBridge.openInExternalIde('relative');
      expect(open.mock.calls).toEqual([
        ['vscode://file/ordinary', '_blank', 'noopener'],
        ['cursor://file/work/Project%20%232', '_blank', 'noopener'],
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
