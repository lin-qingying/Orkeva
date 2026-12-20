import type { Graph, GraphNode } from '@orkeva/shared';
import { GitBranch, Play, Plus, Trash2 } from 'lucide-react';
import type { ContextMenuItem } from '../../components/ui/ContextMenu';
import { apiClient } from '../../services/api-client';
import type { NodeComposerRequest } from '../../stores/graphStore';
import type { TranslationKey } from '../../subsystems/i18n';
import { captureReviewStartAttempt, rerunWithReviewInputFeedback } from '../inspector/review-document-start-notice';
import { showsGenericNodeRerun } from './node-display-role';

type CanvasNodeActions = {
  activeTaskId: string;
  graph: Graph | null;
  target: GraphNode;
  isZh: boolean;
  t: (key: TranslationKey) => string;
  openNodeComposer: (request: NodeComposerRequest) => void;
  onDelete: (id: string) => void;
};

export function canvasNodeContextMenuItems({
  activeTaskId, graph, target, isZh, t, openNodeComposer, onDelete,
}: CanvasNodeActions): ContextMenuItem[] {
  const items: ContextMenuItem[] = [];
  if (showsGenericNodeRerun(target)) {
    items.push({
      id: 'rerun',
      label: t('canvas.rerun'),
      icon: <Play className="h-3.5 w-3.5" />,
      onSelect: () => void rerunWithReviewInputFeedback(
        activeTaskId, target.id, captureReviewStartAttempt(activeTaskId, graph), isZh,
      ),
    });
  }
  items.push({
    id: 'fork',
    label: t('canvas.fork'),
    icon: <GitBranch className="h-3.5 w-3.5" />,
    onSelect: () => void apiClient.forkNode(activeTaskId, target.id),
  });
  items.push({
    id: 'append',
    label: t('canvas.append'),
    icon: <Plus className="h-3.5 w-3.5" />,
    onSelect: () =>
      openNodeComposer({
        mode: 'append',
        parentNodeId: target.id,
        defaultType: target.type === 'verify' ? 'fix' : target.type === 'explore' ? 'code' : 'verify',
        defaultPayloadMode:
          target.type === 'code' || target.type === 'test' || target.type === 'fix'
            ? 'diff'
            : target.type === 'verify'
              ? 'error'
              : 'summary',
      }),
  });
  if (target.type !== 'goal') {
    items.push({
      id: 'delete',
      label: t('canvas.deleteNode'),
      icon: <Trash2 className="h-3.5 w-3.5" />,
      danger: true,
      dividerAbove: true,
      onSelect: () => onDelete(target.id),
    });
  }
  return items;
}
