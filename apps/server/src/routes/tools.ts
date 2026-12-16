import path from 'node:path';
import { Hono } from 'hono';
import { isInspection } from '../engine/execution-permissions.js';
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

    const definition = toolRegistry.get(body.tool);
    if (!definition || !isInspection(definition)) {
      return c.json({ error: '此入口只支持本地只读检查。其他操作请通过已授权的节点执行。' }, 403);
    }

    let repoPath: string | undefined;
    if (body.repoPath) {
      const normalized = path.resolve(body.repoPath);
      const projects = await projectService.listProjects();
      const matched = projects.find((p) => {
        const pNorm = path.resolve(p.repoPath);
        return process.platform === 'win32'
          ? pNorm.toLowerCase() === normalized.toLowerCase()
          : pNorm === normalized;
      });
      if (!matched) {
        return c.json({ error: 'Requested repoPath does not match any registered project' }, 403);
      }
      repoPath = matched.repoPath;
    }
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
      authorizeTool: isInspection,
    });

    return c.json({ result });
  });

  return router;
}
