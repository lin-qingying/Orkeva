import { Hono } from 'hono';
import { createNativeFolderPicker, type NativeFolderPickerResult } from '../infrastructure/fs/native-folder-picker.js';
import type { LocalWorkspaceFs } from '../infrastructure/fs/workspace-fs.js';

const localHost = /^(?:127\.0\.0\.1|localhost)(?::([1-9]\d{0,4}))?$/i;
const jsonContentType = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i;
type SelectNativeFolder = () => Promise<NativeFolderPickerResult>;

function isLocalSameOrigin(host?: string, origin?: string, fetchSite?: string): boolean {
  if (!host || !origin || (fetchSite !== undefined && fetchSite !== 'same-origin')) return false;
  const match = localHost.exec(host);
  if (!match || (match[1] !== undefined && Number(match[1]) > 65_535)) return false;

  // Both dev and production use HTTP. Vite forwards the browser's original
  // Host header rather than replacing its port with the backend server port.
  return origin.toLowerCase() === `http://${host.toLowerCase()}`;
}

export function createWorkspaceRoutes(fsPort: LocalWorkspaceFs, selectFolder: SelectNativeFolder = createNativeFolderPicker()) {
  const router = new Hono();

  // Built-in local folder browser for attaching real repositories
  router.get('/folders', async (c) => {
    const targetPath = c.req.query('path');
    const listing = await fsPort.browseLocalFolders(targetPath);
    return c.json(listing);
  });

  // Only the same-origin loopback workbench may open a native dialog.
  router.post('/select-folder', async (c) => {
    if (!isLocalSameOrigin(c.req.header('host'), c.req.header('origin'), c.req.header('sec-fetch-site'))
        || c.req.header('x-orkeva-folder-picker') !== '1') {
      return c.json({ error: 'Forbidden' }, 403);
    }

    if (!jsonContentType.test(c.req.header('content-type') ?? '')) {
      return c.json({ error: 'Expected application/json' }, 415);
    }

    // The user selects the folder in the native dialog. No request data ever
    // becomes a starting folder, argument, or command line for the picker.
    let result: NativeFolderPickerResult;
    try {
      result = await selectFolder();
    } catch {
      result = { status: 'error' };
    }
    c.header('Cache-Control', 'private, no-store');
    return c.json(result);
  });

  return router;
}
