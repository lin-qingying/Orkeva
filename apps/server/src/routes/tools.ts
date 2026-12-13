import { Hono } from 'hono';
import type { ToolRegistry } from '@orkeva/core';
import type { LocalSettingsStore } from '../infrastructure/config/settings-store.js';
import type { McpManager } from '../infrastructure/mcp/mcp-manager.js';
import type { ProjectService } from '../services/project-service.js';

export function createToolRoutes(
  toolRegistry: ToolRegistry,
  projectService: ProjectService,
  settingsStore: LocalSettingsStore,
  mcpManager?: McpManager,
) {
  const router = new Hono();

  router.get('/', (c) => {
    return c.json({
      tools: toolRegistry.listDescriptors(),
      mcpServers: mcpManager?.getStatuses() ?? [],
    });
  });

  router.post('/mcp/reload', async (c) => {
    if (!mcpManager) return c.json({ mcpServers: [], tools: toolRegistry.listDescriptors() });
    const statuses = await mcpManager.syncWithSettings(settingsStore.getSettings().mcpServers);
    return c.json({ mcpServers: statuses, tools: toolRegistry.listDescriptors() });
  });

  router.post('/execute', async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as {
      tool?: string;
      input?: unknown;
      projectId?: string;
      repoPath?: string;
    };

    if (!body.tool) {
      return c.json({ error: 'Missing tool name' }, 400);
    }

    let repoPath = body.repoPath;
    if (!repoPath && body.projectId) {
      const project = await projectService.getProject(body.projectId);
      repoPath = project?.repoPath;
    }
    if (!repoPath) {
      const def = await projectService.ensureDefaultProject();
      repoPath = def.repoPath;
    }

    const settings = settingsStore.getSettings();
    const result = await toolRegistry.execute(body.tool, body.input ?? {}, {
      repoPath,
      guardrails: settings.guardrails,
      network: settings.network,
    });

    return c.json({ result });
  });

  return router;
}
