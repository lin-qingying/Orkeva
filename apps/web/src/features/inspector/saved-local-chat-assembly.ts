import { LocalChatAssemblySchema, type LocalChatAssembly, type Run } from '@orkeva/shared';

/** Read only known states from a saved attempt. Never infer from its content or live graph. */
export function savedLocalChatAssemblies(run: Run | undefined): ReadonlyMap<number, LocalChatAssembly> {
  const saved = new Map<number, LocalChatAssembly>();
  const manifest = run?.inputManifest;
  if (!run || typeof run.id !== 'string' || !run.id.trim() || run.id.startsWith('run_preview_') ||
    typeof run.nodeId !== 'string' || !run.nodeId.trim() || run.nodeId !== run.compiledContext?.nodeId || manifest?.version !== 1 || !Array.isArray(manifest.handoffs)) return saved;
  const turns = new Set<number>();
  for (const handoff of manifest.handoffs) {
    const turn = handoff?.turn;
    if (!Number.isSafeInteger(turn) || turn <= 0) continue;
    if (turns.has(turn)) {
      saved.delete(turn);
      continue;
    }
    turns.add(turn);
    if (handoff.adapter !== 'text' || handoff.edgeFormat !== 'xml') continue;
    const state = LocalChatAssemblySchema.safeParse(handoff.firstChatRequest);
    if (state.success) saved.set(turn, state.data);
  }
  return new Map([...saved].sort(([a], [b]) => a - b));
}
