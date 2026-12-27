import type { PublicToolDescriptor } from '@orkeva/core';

export interface McpCatalogServer {
  id: string;
  name: string;
  enabled: boolean;
  status: 'connected' | 'connecting' | 'disconnected' | 'error';
  toolCount: number;
  tools: string[];
  error?: string;
}

/** Both catalog GET and reconnect POST return one complete runtime snapshot. */
export interface McpCatalogSnapshot {
  tools: PublicToolDescriptor[];
  mcpServers: McpCatalogServer[];
}

const categories = new Set(['filesystem', 'search', 'edit', 'git', 'runtime', 'graph', 'mcp']);
const permissions = new Set(['read', 'write', 'execute', 'network', 'graph']);
const statuses = new Set(['connected', 'connecting', 'disconnected', 'error']);
const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const optionalString = (value: unknown) => value === undefined || typeof value === 'string';

function validTool(value: unknown): value is PublicToolDescriptor {
  return record(value) && typeof value.name === 'string' && !!value.name.trim() &&
    typeof value.category === 'string' && categories.has(value.category) &&
    typeof value.permission === 'string' && permissions.has(value.permission) &&
    typeof value.description === 'string' && typeof value.descriptionZh === 'string' &&
    (value.source === undefined || value.source === 'builtin' || value.source === 'mcp') && optionalString(value.serverName);
}

function validServer(value: unknown): value is McpCatalogServer {
  return record(value) && typeof value.id === 'string' && !!value.id.trim() && typeof value.name === 'string' &&
    typeof value.enabled === 'boolean' && typeof value.status === 'string' && statuses.has(value.status) &&
    typeof value.toolCount === 'number' && Number.isSafeInteger(value.toolCount) && value.toolCount >= 0 &&
    Array.isArray(value.tools) && value.tools.every(item => typeof item === 'string') &&
    value.toolCount === value.tools.length && optionalString(value.error);
}

/** Never combine fresh tool descriptors with an older or missing status list. */
export function readMcpCatalogSnapshot(value: unknown): McpCatalogSnapshot {
  if (!record(value) || !Array.isArray(value.tools) || !value.tools.every(validTool) ||
      !Array.isArray(value.mcpServers) || !value.mcpServers.every(validServer)) {
    throw new Error('Invalid MCP catalog receipt');
  }
  return { tools: value.tools, mcpServers: value.mcpServers };
}
