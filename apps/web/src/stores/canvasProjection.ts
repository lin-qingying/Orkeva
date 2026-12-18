import type { Graph, GraphNode } from '@orkeva/shared';

// Only presentation fields written by the live-event reducers. Membership,
// topology, prompts, config, geometry and the reviewed plan never come from them.
const displayFields = [
  'streamKind', 'streamPreview', 'activeTools', 'completedTools', 'tokensUsed',
  'durationMs', 'costUsd', 'status', 'latestRunId', 'guardRequest', 'artifact', 'toolSnapshot',
] as const satisfies readonly (keyof GraphNode)[];

export function projectCanvas(base: Graph | null, previous: Graph | null, display: Graph | null): Graph | null {
  if (!base || !previous || !display || base.id !== previous.id) return base;
  const originals = new Map(previous.nodes.map(n => [n.id, n]));
  const shown = new Map(display.nodes.map(n => [n.id, n]));
  const nodes = base.nodes.map(node => {
    const before = originals.get(node.id), live = shown.get(node.id);
    if (!before || !live || before === live || before.type !== node.type ||
        (before.latestRunId !== node.latestRunId && live.latestRunId !== node.latestRunId)) return node;
    const overlay: Partial<GraphNode> = {};
    for (const key of displayFields) {
      if (before[key] !== live[key] && (node[key] === before[key] ||
          JSON.stringify(node[key]) === JSON.stringify(before[key]))) {
        Object.assign(overlay, { [key]: live[key] });
      }
    }
    return { ...node, ...overlay };
  });
  return { ...base, nodes };
}
