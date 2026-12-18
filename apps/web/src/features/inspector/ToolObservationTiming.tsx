import type { NodeInputManifest } from '@orkeva/shared';
import { recordedToolObservationTiming } from './tool-observation-timing';

type Handoff = NodeInputManifest['handoffs'][number];

export function ToolObservationTiming({
  recordedAfterTurn, handoffs, isZh,
}: { recordedAfterTurn?: number; handoffs: readonly Handoff[]; isZh: boolean }) {
  const timing = recordedToolObservationTiming(recordedAfterTurn, handoffs);
  const local = (zh: string, en: string) => isZh ? zh : en;
  if (timing.state === 'unknown') {
    return <span className="block text-[var(--text-muted)]">{local(
      '无法核实此结果的轮次或后续本地调用。',
      'This result’s turn and any later local calls could not be verified.',
    )}</span>;
  }
  return <span className="block text-[var(--text-muted)]">
    {local(
      `第 ${timing.afterTurn} 轮本地返回后写入工作消息。`,
      `Added to the local working messages after the turn ${timing.afterTurn} reply.`,
    )}{' '}
    {timing.nextSaved
      ? local(
        `有第 ${timing.nextSaved.turn} 轮的本地适配器记录（${timing.nextSaved.adapterReturned ? '有本地返回' : '未记录返回'}）。无法证实后续请求携带此材料、模型收到或使用了它。`,
        `Saved local adapter record for turn ${timing.nextSaved.turn} (${timing.nextSaved.adapterReturned ? 'local reply recorded' : 'no reply recorded'}). It does not verify that the request included this material or that the model received or used it.`,
      )
      : local('无后续已保存的本地适配器记录。', 'No later local adapter record is saved.')}
  </span>;
}
