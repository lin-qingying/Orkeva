import type { z } from 'zod';
import type { GuardrailSettings, NetworkSettings } from '@orkeva/shared';

export type ToolCategory =
  | 'filesystem'
  | 'search'
  | 'edit'
  | 'git'
  | 'runtime'
  | 'graph'
  | 'mcp';

export type ToolPermission = 'read' | 'write' | 'execute' | 'network' | 'graph';

export interface ToolExecutionContext {
  repoPath: string;
  guardrails?: GuardrailSettings;
  network?: NetworkSettings;
  abortSignal?: { aborted: boolean };
  allowOutsideWorkspace?: boolean;
}

export interface ToolResult<TData = unknown> {
  ok: boolean;
  data?: TData;
  error?: string;
  preview: string;
  durationMs: number;
  guardRequired?: {
    action: string;
    reason: string;
  };
}

export interface ToolDefinition<TInput = unknown, TData = unknown> {
  name: string;
  category: ToolCategory;
  permission: ToolPermission;
  description: string;
  descriptionZh: string;
  source?: 'builtin' | 'mcp';
  serverName?: string;
  inputSchema: z.ZodType<TInput, z.ZodTypeDef, unknown>;
  /** Optional raw JSON Schema preserved for external MCP tools instead of lossy Zod conversion */
  rawJsonSchema?: Record<string, unknown>;
  summarizeArgs: (input: TInput) => string;
  execute: (
    input: TInput,
    ctx: ToolExecutionContext,
  ) => Promise<{ data?: TData; preview: string; ok?: boolean; error?: string; guardRequired?: { action: string; reason: string } }>;
}

export interface PublicToolDescriptor {
  name: string;
  category: ToolCategory;
  permission: ToolPermission;
  description: string;
  descriptionZh: string;
  source?: 'builtin' | 'mcp';
  serverName?: string;
}
