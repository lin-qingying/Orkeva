import type { GraphNode } from '@orkeva/shared';

type Endpoint = Pick<GraphNode, 'type' | 'nodeKind' | 'artifactEntity' | 'toolConfig' | 'decisionState'>;
export type PreviewRelation = 'data' | 'order' | 'lineage';
export type PreviewCondition = 'success' | 'failure' | 'settled';
type Material = 'summary' | 'files' | 'diff' | 'failure' | 'verification' | 'document';

export interface CandidatePort {
  id: string;
  material: Material;
  zh: string;
  en: string;
}
type Contract = { inputs: readonly CandidatePort[]; outputs: readonly CandidatePort[] };

const summaryOut = { id: 'summary', material: 'summary', zh: '结论摘要', en: 'Summary' } as const;
const filesOut = { id: 'files', material: 'files', zh: '文件资料', en: 'File evidence' } as const;
const diffOut = { id: 'diff', material: 'diff', zh: '文件变更', en: 'File changes' } as const;
const failureOut = { id: 'failure', material: 'failure', zh: '失败证据', en: 'Failure evidence' } as const;
const verificationOut = { id: 'verification', material: 'verification', zh: '验证结果', en: 'Verification result' } as const;
const documentOut = { id: 'document', material: 'document', zh: '正文', en: 'Document' } as const;

const requirements = { ...summaryOut, id: 'requirements', zh: '需求摘要', en: 'Requirements summary' };
const references = { ...filesOut, id: 'references', zh: '参考文件', en: 'Reference files' };
const changes = { ...diffOut, id: 'changes', zh: '待检变更', en: 'Changes to inspect' };
const evidence = { ...failureOut, id: 'diagnostic', zh: '待处理的失败', en: 'Failure to address' };
const evidenceIn = { ...verificationOut, id: 'proof', zh: '验证证据', en: 'Verification evidence' };
const draft = { ...documentOut, id: 'draft', zh: '参考正文', en: 'Reference document' };

const noContract: Contract = { inputs: [], outputs: [] };

// This deliberately describes proposed socket capabilities, not legacy edge
// mappings or a promise that the current runner produces any such material.
export function candidatePortContract(node: Endpoint): Contract {
  // Match the rendered object's role before consulting a process type left
  // behind by an in-place morph or an older graph.
  if (node.nodeKind === 'group' || node.type === 'group' ||
    node.nodeKind === 'tool' || node.type === 'tool' || node.toolConfig ||
    node.nodeKind === 'decision' || node.type === 'decision' || node.decisionState) return noContract;
  if (node.nodeKind === 'artifact' || node.artifactEntity || node.type === 'artifact') {
    return node.artifactEntity?.kind === 'document' || node.artifactEntity?.kind === 'structured'
      ? { inputs: [], outputs: [documentOut] }
      : noContract;
  }
  switch (node.type) {
    case 'explore':
      return { inputs: [requirements], outputs: [summaryOut, filesOut] };
    case 'plan':
      return { inputs: [requirements, references], outputs: [summaryOut, documentOut] };
    case 'code':
    case 'test':
    case 'docs':
      return { inputs: [requirements, references, changes], outputs: [summaryOut, diffOut] };
    case 'fix':
      return { inputs: [requirements, references, changes, evidence], outputs: [summaryOut, diffOut] };
    case 'verify':
    case 'shell':
      return { inputs: [requirements, changes], outputs: [verificationOut, failureOut] };
    case 'review':
      return { inputs: [requirements, references, changes, evidenceIn, draft], outputs: [summaryOut] };
    default:
      return noContract;
  }
}

type ProposedBinding =
  | { relation: 'data'; outlet?: string; inlet?: string }
  | { relation: 'order'; condition?: PreviewCondition }
  | { relation: 'lineage' };

export type BindingPreviewResult =
  | { state: 'matched'; material: Material }
  | { state: 'missing-ports' | 'choose-ports' | 'unknown-port' | 'type-mismatch' | 'choose-condition' }
  | { state: 'order-only'; condition: PreviewCondition }
  | { state: 'lineage-only' };

export function previewBinding(
  source: Contract, target: Contract, selection: ProposedBinding,
): BindingPreviewResult {
  if (selection.relation === 'lineage') return { state: 'lineage-only' };
  if (selection.relation === 'order') {
    return selection.condition ? { state: 'order-only', condition: selection.condition } : { state: 'choose-condition' };
  }
  if (!source.outputs.length || !target.inputs.length) return { state: 'missing-ports' };
  if (!selection.outlet || !selection.inlet) return { state: 'choose-ports' };
  const sourcePort = source.outputs.find((port) => port.id === selection.outlet);
  const targetPort = target.inputs.find((port) => port.id === selection.inlet);
  if (!sourcePort || !targetPort) return { state: 'unknown-port' };
  return sourcePort.material === targetPort.material
    ? { state: 'matched', material: sourcePort.material }
    : { state: 'type-mismatch' };
}
