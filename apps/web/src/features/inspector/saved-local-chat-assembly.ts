import {
  LocalChatAssemblySchema, LocalResponsesAssemblySchema, type LocalChatAssembly, type LocalResponsesAssembly,
  type NodeInputManifest, type Run,
} from '@orkeva/shared';

type Handoff = NodeInputManifest['handoffs'][number];

/** Read only known states from a saved attempt. Never infer from its content or live graph. */
function savedAssemblies<T extends string>(run: Run | undefined, read: (handoff: Handoff) => T | undefined): ReadonlyMap<number, T> {
  const saved = new Map<number, T>();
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
    const state = read(handoff);
    if (state !== undefined) saved.set(turn, state);
  }
  return new Map([...saved].sort(([a], [b]) => a - b));
}

export function savedLocalChatAssemblies(run: Run | undefined): ReadonlyMap<number, LocalChatAssembly> {
  return savedAssemblies(run, handoff => {
    if (handoff.firstResponsesRequest !== undefined) return undefined;
    const state = LocalChatAssemblySchema.safeParse(handoff.firstChatRequest);
    return state.success ? state.data : undefined;
  });
}

export function savedLocalResponsesAssemblies(run: Run | undefined): ReadonlyMap<number, LocalResponsesAssembly> {
  return savedAssemblies(run, handoff => {
    // A Responses turn cannot also hold a Chat request receipt.
    if (handoff.firstChatRequest !== undefined) return undefined;
    const state = LocalResponsesAssemblySchema.safeParse(handoff.firstResponsesRequest);
    return state.success ? state.data : undefined;
  });
}
