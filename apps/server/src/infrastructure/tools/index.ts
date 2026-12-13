import { ToolRegistry, type ToolDefinition } from '@orkeva/core';
import { EDIT_TOOLS } from './edit-tools.js';
import { FS_TOOLS } from './fs-tools.js';
import { GIT_TOOLS } from './git-tools.js';
import { READ_SEARCH_TOOLS } from './read-search-tools.js';
import { RUNTIME_AND_GRAPH_TOOLS } from './runtime-tools.js';

export function createBuiltinToolRegistry(): ToolRegistry {
  const registry = new ToolRegistry();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const allTools: Array<ToolDefinition<any, any>> = [
    ...FS_TOOLS,
    ...READ_SEARCH_TOOLS,
    ...EDIT_TOOLS,
    ...GIT_TOOLS,
    ...RUNTIME_AND_GRAPH_TOOLS,
  ];
  for (const tool of allTools) {
    registry.register(tool);
  }
  return registry;
}
