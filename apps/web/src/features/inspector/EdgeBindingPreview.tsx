import { useState } from 'react';
import type { GraphNode } from '@orkeva/shared';
import {
  candidatePortContract, previewBinding,
  type BindingPreviewResult, type CandidatePort, type PreviewCondition, type PreviewRelation,
} from './edge-binding-preview';

const conditions = {
  success: ['完成且成功', 'Complete successfully'],
  failure: ['完成且失败', 'Complete with failure'],
  settled: ['结束（成功或失败）', 'Finish (success or failure)'],
} as const;

const descriptions: Record<BindingPreviewResult['state'], [string, string]> = {
  'matched': [
    '拟定类型匹配。未来实际运行仍需此输出确实产生并完成版本绑定。',
    'Proposed types match. Execution would still require the output and a resolved version.',
  ],
  'missing-ports': ['这组节点没有足够的候选端口，不能推定一个数据绑定。', 'This pair has no complete proposed ports. A data binding cannot be inferred.'],
  'choose-ports': ['请分别选择输出和输入。', 'Choose both an output and an input.'],
  'unknown-port': ['当前角色下没有找到所选端口，请重新选择。', 'The selected port is unavailable for this role. Choose another.'],
  'type-mismatch': ['这两个端口的材料类型不同，不会自动转换或改用摘要。', 'These ports accept different materials. No automatic conversion or summary fallback.'],
  'choose-condition': ['请选择等待条件。纯顺序关系不传入正文。', 'Choose a condition. An order-only dependency carries no content.'],
  'order-only': ['只等待所选条件，不给下游传任何材料。', 'Waits for the selected condition without delivering any material.'],
  'lineage-only': ['只说明衍生来源，不等待、不传入材料。', 'Shows lineage only: no execution gate and no material.'],
};

const selectClass = 'w-full rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] p-1 text-ui-11px text-[var(--text-primary)]';

function PortPicker({ label, ports, value, onChange, isZh }: {
  label: string; ports: readonly CandidatePort[]; value: string; onChange: (id: string) => void; isZh: boolean;
}) {
  return (
    <label className="block space-y-1">
      <span>{label}</span>
      <select className={selectClass} value={value} onChange={(e) => onChange(e.target.value)} disabled={ports.length === 0}>
        <option value="">{isZh ? '选择候选端口' : 'Choose a proposed port'}</option>
        {ports.map((port) => (<option key={port.id} value={port.id}>{isZh ? port.zh : port.en}</option>))}
      </select>
    </label>
  );
}

export function EdgeBindingPreview({ source, target, isZh }: {
  source: GraphNode; target: GraphNode; isZh: boolean;
}) {
  const [relation, setRelation] = useState<PreviewRelation | ''>('');
  const [outlet, setOutlet] = useState('');
  const [inlet, setInlet] = useState('');
  const [condition, setCondition] = useState<PreviewCondition | ''>('');
  const from = candidatePortContract(source);
  const to = candidatePortContract(target);
  const result = relation === '' ? null : previewBinding(from, to,
    relation === 'data' ? { relation, outlet, inlet }
      : relation === 'order' ? { relation, condition: condition || undefined } : { relation });
  // `nokey` opts these controls out of XYFlow's canvas pan hotkey,
  // leaving Space available to the native disclosure summary.
  return (
    <details
      data-canvas-read-only-preview
      className="nokey space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-ui-11px text-[var(--text-secondary)]"
    >
      <summary className="cursor-pointer font-medium text-[var(--text-primary)]">
        {isZh ? '具名端口预演（只读）' : 'Named port preview (read-only)'}
      </summary>
      <p>{isZh
        ? '此处模拟两个节点的拟定契约。不会转换现有连线、更改图或开始执行。'
        : 'Try a proposed contract for these two nodes. This will not convert the existing edge, edit the graph, or run anything.'}</p>
      <label className="block space-y-1">
        <span>{isZh ? '预演关系' : 'Proposed relation'}</span>
        <select className={selectClass} value={relation} onChange={(e) => setRelation(e.target.value as PreviewRelation | '')}>
          <option value="">{isZh ? '选择关系' : 'Choose a relation'}</option>
          <option value="data">{isZh ? '传递数据' : 'Data'}</option>
          <option value="order">{isZh ? '只等顺序' : 'Order only'}</option>
          <option value="lineage">{isZh ? '只记谱系' : 'Lineage only'}</option>
        </select>
      </label>
      {relation === 'data' && (
        <div className="grid grid-cols-2 gap-2">
          <PortPicker label={isZh ? '上游输出' : 'Source output'} ports={from.outputs} value={outlet} onChange={setOutlet} isZh={isZh} />
          <PortPicker label={isZh ? '下游输入' : 'Target input'} ports={to.inputs} value={inlet} onChange={setInlet} isZh={isZh} />
        </div>
      )}
      {relation === 'order' && (
        <label className="block space-y-1">
          <span>{isZh ? '等待条件' : 'Condition'}</span>
          <select className={selectClass} value={condition} onChange={(e) => setCondition(e.target.value as PreviewCondition | '')}>
            <option value="">{isZh ? '选择何时解除等待' : 'Choose when to release the wait'}</option>
            {Object.entries(conditions).map(([id, labels]) => (
              <option key={id} value={id}>{labels[isZh ? 0 : 1]}</option>
            ))}
          </select>
        </label>
      )}
      <p role="status">{result ? descriptions[result.state][isZh ? 0 : 1] : ''}</p>
    </details>
  );
}
