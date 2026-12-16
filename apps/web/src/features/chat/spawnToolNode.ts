import { localToolExample } from '../../services/tool-example';
import type { ToolNodeConfig, ToolNodeKind } from '@orkeva/shared';
import { apiClient } from '../../services/api-client';

export function buildDefaultToolNodePayload(
  toolKind: ToolNodeKind,
  isZh: boolean,
): { title: string; prompt: string; toolConfig: ToolNodeConfig } {
  switch (toolKind) {
    case 'terminal':
      return {
        title: isZh ? '实时终端' : 'Live Terminal',
        prompt: isZh ? '交互式终端会话' : 'Interactive terminal session',
        toolConfig: { toolKind: 'terminal', command: '' },
      };
    case 'browser':
      return {
        title: isZh ? '内置浏览器' : 'Live Browser',
        prompt: localToolExample(),
        toolConfig: {
          toolKind: 'browser',
          url: localToolExample(),
          viewport: 'desktop',
        },
      };
    case 'database':
      return {
        title: isZh ? '数据库工坊' : 'SQLite Workbench',
        prompt: "SELECT name FROM sqlite_master WHERE type='table';",
        toolConfig: {
          toolKind: 'database',
          dbPath: '',
          sql: "SELECT name FROM sqlite_master WHERE type='table';",
        },
      };
    case 'http_client':
      return {
        title: isZh ? 'HTTP 请求台' : 'HTTP Client',
        prompt: `GET ${localToolExample()}`,
        toolConfig: {
          toolKind: 'http_client',
          method: 'GET',
          url: localToolExample(),
        },
      };
    case 'live_preview':
    default:
      return {
        title: isZh ? '实时预览' : 'Live Preview',
        prompt: 'HTML / SVG / Mermaid',
        toolConfig: {
          toolKind: 'live_preview',
          previewFormat: 'html',
          previewCode: '<h1>Live Preview</h1>',
        },
      };
  }
}

export async function spawnToolNodeOnTask(
  taskId: string,
  toolKind: ToolNodeKind,
  isZh: boolean,
) {
  const payload = buildDefaultToolNodePayload(toolKind, isZh);
  const { node } = await apiClient.createNode(taskId, {
    title: payload.title,
    prompt: payload.prompt,
    type: 'tool',
    nodeKind: 'tool',
    placementHint: 'flow',
    toolConfig: payload.toolConfig,
    autoRun: false,
  });
  return node;
}
