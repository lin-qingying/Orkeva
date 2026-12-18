import { memo, useCallback, useLayoutEffect, useRef } from 'react';
import { useStore, type ReactFlowState } from '@xyflow/react';
import { Check, Circle, Files, LoaderCircle } from 'lucide-react';
import type { GraphNode } from '@orkeva/shared';
import { useI18n } from '../../../subsystems/i18n';
import { NODE_TYPE_META } from '../theme';
import { NodeRoleIcon, type NodeHighlightState } from './NodePrimitives';
import { getNodeOverviewDensity, type NodeOverviewDensity } from './node-overview-state';
import './node-overview.css';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
}

export const NodeOverview = memo(function NodeOverview({ node, highlightState }: Props) {
  const { locale, t } = useI18n();
  const previousDensity = useRef<NodeOverviewDensity>('detail');
  const selectDensity = useCallback(
    (state: ReactFlowState) => getNodeOverviewDensity(previousDensity.current, state.transform[2]),
    [],
  );
  const density = useStore(selectDensity);
  useLayoutEffect(() => {
    previousDensity.current = density;
  }, [density]);

  if (density === 'detail') return null;
  const typeMeta = NODE_TYPE_META[node.type];
  const role = locale === 'zh-CN' ? typeMeta.labelZh : typeMeta.labelEn;
  const title = node.type === 'goal' ? (node.prompt.trim() || node.title) : node.title;
  const changedFiles = node.artifact?.filesChanged ?? 0;
  const StatusIcon = node.status === 'running' ? LoaderCircle : node.status === 'completed' ? Check : Circle;

  // This is an inert visual summary. The original card and its readable contents stay in the tree.
  return (
    <div
      className={`orkeva-node-overview ${highlightState === 'dimmed' ? 'opacity-35 saturate-50' : ''}`}
      data-overview-density={density}
      aria-hidden="true"
    >
      <div className="orkeva-overview-row">
        <NodeRoleIcon type={node.type} className="orkeva-overview-icon" />
        <strong className="orkeva-overview-title">{title}</strong>
        {changedFiles > 0 && (
          <span className="orkeva-overview-changes">
            <Files className="orkeva-overview-icon" />
            {changedFiles > 99 ? '99+' : changedFiles}
          </span>
        )}
        <StatusIcon className="orkeva-overview-icon orkeva-overview-status" />
      </div>
      <div className="orkeva-overview-meta">
        <span>{role}</span>
        <span>{t(`node.status.${node.status}`)}</span>
      </div>
    </div>
  );
});
