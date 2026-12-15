import { Hono } from 'hono';
import { NetworkSettingsSchema, UpdateSettingsRequestSchema } from '@orkeva/shared';
import type { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import { probeOutboundNetwork } from '../infrastructure/net/outbound-fetch.js';

export function createSettingsRoutes(
  settingsStore: LocalSettingsStore,
  onMcpServersChanged?: (servers: ReturnType<LocalSettingsStore['getSettings']>['mcpServers']) => void,
) {
  const router = new Hono();

  router.get('/', (c) => {
    return c.json({ settings: settingsStore.getSettings() });
  });

  router.patch('/', async (c) => {
    const body = await c.req.json().catch(() => ({}));
    const parsed = UpdateSettingsRequestSchema.safeParse(body);
    if (!parsed.success) {
      return c.json({ error: 'Invalid settings update', issues: parsed.error.issues }, 400);
    }
    const settings = settingsStore.update(parsed.data);
    if (parsed.data.mcpServers && onMcpServersChanged) {
      onMcpServersChanged(settings.mcpServers);
    }
    return c.json({ settings });
  });

  router.post('/reset', (c) => {
    const settings = settingsStore.resetToDefaults();
    if (onMcpServersChanged) {
      onMcpServersChanged(settings.mcpServers);
    }
    return c.json({ settings });
  });

  router.post('/network/test', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      targetUrl?: string;
      network?: unknown;
    };
    const currentNet = settingsStore.getSettings().network;
    const netParsed = body.network
      ? NetworkSettingsSchema.safeParse({ ...currentNet, ...(body.network as object) })
      : { success: true as const, data: currentNet };
    const effectiveNet = netParsed.success ? netParsed.data : currentNet;
    const result = await probeOutboundNetwork(
      body.targetUrl || 'https://api.openai.com',
      effectiveNet,
    );
    return c.json({ result });
  });

  return router;
}
