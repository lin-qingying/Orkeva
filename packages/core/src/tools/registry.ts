import type {
  PublicToolDescriptor,
  ToolDefinition,
  ToolExecutionContext,
  ToolResult,
} from './types.js';

export class ToolRegistry {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private readonly tools = new Map<string, ToolDefinition<any, any>>();

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  public register<TInput, TData>(tool: ToolDefinition<TInput, TData>): this {
    this.tools.set(tool.name, tool as ToolDefinition<any, any>);
    return this;
  }

  public unregister(name: string): boolean {
    return this.tools.delete(name);
  }

  public unregisterByPrefix(prefix: string): number {
    let removed = 0;
    for (const key of Array.from(this.tools.keys())) {
      if (key.startsWith(prefix)) {
        this.tools.delete(key);
        removed++;
      }
    }
    return removed;
  }

  public get(name: string): ToolDefinition | undefined {
    return this.tools.get(name);
  }

  public listDescriptors(): PublicToolDescriptor[] {
    return Array.from(this.tools.values()).map((t) => ({
      name: t.name,
      category: t.category,
      permission: t.permission,
      description: t.description,
      descriptionZh: t.descriptionZh,
      source: t.source ?? 'builtin',
      serverName: t.serverName,
    }));
  }

  public async execute(
    name: string,
    rawInput: unknown,
    ctx: ToolExecutionContext,
  ): Promise<ToolResult> {
    const startedAt = Date.now();
    const tool = this.tools.get(name);
    if (!tool) {
      return {
        ok: false,
        error: `Unknown tool: ${name}`,
        preview: `Unknown tool: ${name}`,
        durationMs: 0,
      };
    }

    if (ctx.authorizeTool && !ctx.authorizeTool(tool)) {
      return {
        ok: false,
        denied: true,
        error: 'Tool not authorized for the current execution.',
        preview: 'Tool unavailable for the current execution',
        durationMs: Date.now() - startedAt,
      };
    }
    const parsed = tool.inputSchema.safeParse(rawInput ?? {});
    if (!parsed.success) {
      const msg = parsed.error.issues
        .map((i) => `${i.path.join('.') || 'input'}: ${i.message}`)
        .join('; ');
      return {
        ok: false,
        error: `Invalid arguments: ${msg}`,
        preview: `Invalid args for ${name}`,
        durationMs: Date.now() - startedAt,
      };
    }

    try {
      const out = await tool.execute(parsed.data, ctx);
      return {
        ok: out.ok ?? !out.error,
        data: out.data,
        error: out.error,
        preview: out.preview,
        guardRequired: out.guardRequired,
        durationMs: Date.now() - startedAt,
      };
    } catch (err) {
      if (err instanceof Error && err.name === 'OutsideWorkspaceError') {
        const absTarget = (err as { absPath?: string }).absPath ?? '';
        if (ctx.guardrails?.confirmOutsideWorkspace !== false && !ctx.allowOutsideWorkspace) {
          return {
            ok: false,
            error: err.message,
            preview: `Outside workspace confirmation required`,
            durationMs: Date.now() - startedAt,
            guardRequired: {
              kind: 'outside-workspace',
              action: `${name}: ${absTarget || err.message}`,
              reason: `工作区越界访问确认：${err.message}`,
            },
          };
        }
      }
      const msg = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        error: msg,
        preview: `Error: ${msg.slice(0, 120)}`,
        durationMs: Date.now() - startedAt,
      };
    }
  }
}
