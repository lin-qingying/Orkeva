import { Hono } from 'hono';
import type { LocalAssetStore } from '../infrastructure/assets/asset-store.js';

export function createAssetRoutes(assetStore: LocalAssetStore) {
  const router = new Hono();

  router.post('/:taskId', async (c) => {
    const taskId = c.req.param('taskId');
    const body = (await c.req.json().catch(() => ({}))) as {
      dataUrl?: string;
      base64?: string;
      mimeType?: string;
      fileName?: string;
    };

    let rawBase64 = body.base64 ?? '';
    let mimeType = body.mimeType || 'application/octet-stream';
    if (body.dataUrl) {
      const m = /^data:([^;,]+)(?:;[^,]+)*;base64,(.+)$/s.exec(body.dataUrl);
      if (m) {
        mimeType = m[1]!;
        rawBase64 = m[2]!;
      }
    }

    if (!rawBase64) {
      return c.json({ error: 'Missing base64 or dataUrl payload' }, 400);
    }

    const buffer = Buffer.from(rawBase64, 'base64');
    if (buffer.length > 25 * 1024 * 1024) {
      return c.json({ error: 'Asset exceeds 25MB limit' }, 413);
    }

    const saved = await assetStore.saveBuffer({
      taskId,
      buffer,
      mimeType,
      fileName: body.fileName,
    });
    return c.json({ asset: saved }, 201);
  });

  router.get('/:taskId/:fileName', async (c) => {
    const found = await assetStore.readAsset(c.req.param('taskId'), c.req.param('fileName'));
    if (!found) return c.json({ error: 'Asset not found' }, 404);
    return new Response(new Uint8Array(found.buffer), {
      status: 200,
      headers: {
        'Content-Type': found.mimeType,
        'Cache-Control': 'public, max-age=86400',
      },
    });
  });

  return router;
}
