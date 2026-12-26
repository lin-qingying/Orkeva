import { useLayoutEffect, useRef, useState } from 'react';
import type { GraphNode } from '@orkeva/shared';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { IconButton } from '../../../components/ui/ActionButton';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useI18n } from '../../../subsystems/i18n';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit, type CanvasTaskVisit } from '../canvas-task-visit';
import { namedCanvasAction, useCanvasNodeActionTarget } from '../node-action-target';
import {
  artifactRevisionMoveView, artifactRevisionNeighbors, captureArtifactRevisionMove,
  type ArtifactRevisionMove, type RevisionDirection,
} from './artifact-revision-target';

type RevisionRequest = {
  visit: CanvasTaskVisit;
  nodeId: string;
  direction: RevisionDirection;
  move: ArtifactRevisionMove;
  source: HTMLButtonElement;
  ownedFocus: boolean;
};
type RevisionIssue = 'switch-failed' | 'not-confirmed';

function currentMoveView(request: RevisionRequest, state = useGraphStore.getState()) {
  if (!isCurrentCanvasTaskVisit(request.visit, state)) return;
  const node = state.graph?.nodes.find(item => item.id === request.nodeId);
  return artifactRevisionMoveView(node?.artifactEntity, request.move);
}

export function useArtifactRevisionNavigation(node: GraphNode, { blocked }: { blocked: boolean }) {
  const [flight, setFlight] = useState<{ request: RevisionRequest; settled: boolean } | null>(null);
  const [failure, setFailure] = useState<{ request: RevisionRequest; issue: RevisionIssue } | null>(null);
  const live = useRef<RevisionRequest | null>(null);
  const requestIsCurrent = useGraphStore(state => {
    const request = flight?.request ?? failure?.request;
    return !request || (request.nodeId === node.id && currentMoveView(request, state) !== undefined);
  });
  useLayoutEffect(() => () => { live.current = null; }, []);
  useLayoutEffect(() => {
    if (!requestIsCurrent) {
      live.current = null;
      setFlight(null);
      setFailure(null);
    }
  }, [requestIsCurrent]);

  const visibleFlight = requestIsCurrent ? flight : null;
  const issue = requestIsCurrent && failure && artifactRevisionMoveView(node.artifactEntity, failure.request.move) === 'opening'
    ? failure.issue : null;

  const finish = (request: RevisionRequest) => {
    if (live.current !== request) return;
    live.current = null;
    setFlight(null);
  };

  const step = (direction: RevisionDirection, source: HTMLButtonElement) => {
    const state = useGraphStore.getState();
    if (blocked || (live.current && currentMoveView(live.current, state))) return;
    const visit = captureCanvasTaskVisit(state);
    const current = state.graph?.nodes.find(item => item.id === node.id)?.artifactEntity;
    const move = captureArtifactRevisionMove(current, direction);
    // Do not dispatch an action from a stale render before it paints the newer authority.
    const rendered = captureArtifactRevisionMove(node.artifactEntity, direction);
    if (!visit || !move || !rendered || rendered.from.id !== move.from.id || rendered.target.id !== move.target.id ||
        rendered.from.version !== move.from.version || rendered.target.version !== move.target.version || rendered.kind !== move.kind) return;
    const request: RevisionRequest = {
      visit, nodeId: node.id, direction, move, source, ownedFocus: source.ownerDocument.activeElement === source,
    };
    live.current = request;
    setFailure(null);
    setFlight({ request, settled: false });

    const settle = (problem: RevisionIssue) => {
      if (live.current !== request) return;
      const view = currentMoveView(request);
      if (view === 'target') {
        // Keep the origin focusable until the rendered neighbor is available
        // and the control can hand off focus before becoming native disabled.
        setFlight({ request, settled: true });
        return;
      }
      finish(request);
      if (view === 'opening') setFailure({ request, issue: problem });
    };
    void (async () => {
      try {
        const result = await apiClient.switchArtifactRevision(visit.taskId, node.id, move.target.version);
        if (live.current !== request) return;
        if (result.node?.id !== node.id || artifactRevisionMoveView(result.node.artifactEntity, move) !== 'target') {
          settle('not-confirmed');
          return;
        }
        if (currentMoveView(request) === 'opening') {
          // graph.patched normally arrives before the HTTP acknowledgement.
          // When it does not, reconcile the authoritative graph once (GET),
          // never copy a delayed HTTP node into newer graph state or retry POST.
          await useGraphStore.getState().syncActiveTaskSilently();
        }
        settle('not-confirmed');
      } catch {
        settle('switch-failed');
      }
    })();
  };

  return { blocked, busy: Boolean(visibleFlight), flight: visibleFlight, issue, finish, step };
}

export function ArtifactRevisionControls({ node, navigation, variant = 'document' }: {
  node: GraphNode;
  navigation: ReturnType<typeof useArtifactRevisionNavigation>;
  variant?: 'document' | 'image';
}) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const title = useCanvasNodeActionTarget(node, isZh);
  const previous = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  const entity = node.artifactEntity;
  const neighbors = artifactRevisionNeighbors(entity);
  const activeVersion = entity?.activeVersion ?? 1;
  const flight = navigation.flight;
  useLayoutEffect(() => {
    if (!flight?.settled) return;
    const { request } = flight;
    // Let this render commit its new native boundary states first, but do
    // not take focus from another surface, including a user who left while waiting.
    if (artifactRevisionMoveView(entity, request.move) === 'target' &&
        !neighbors[request.direction] && request.ownedFocus && request.source.isConnected &&
        request.source.ownerDocument.hasFocus() && request.source.ownerDocument.activeElement === request.source) {
      const alternate = request.direction === 'previous' ? next.current : previous.current;
      if (alternate?.isConnected && !alternate.disabled) alternate.focus({ preventScroll: true });
    }
    navigation.finish(request);
  }, [entity, flight, neighbors, navigation]);

  if (!entity || entity.revisions.length <= 1) return null;
  const image = variant === 'image';
  const label = (direction: RevisionDirection) => direction === 'previous'
    ? (isZh ? '上一个版本' : 'Previous revision') : (isZh ? '下一个版本' : 'Next revision');
  const iconClass = image ? 'text-white/80 hover:bg-white/15 hover:text-white' : undefined;
  const outcome = navigation.issue === 'switch-failed' ? (isZh ? '无法切换版本。' : 'Could not switch revision.')
    : navigation.issue === 'not-confirmed' ? (isZh ? '无法确认当前版本。' : 'Could not confirm revision.') : null;
  const renderAction = (direction: RevisionDirection) => {
    const atBoundary = !neighbors[direction];
    const retainingOrigin = flight?.request.direction === direction;
    return <IconButton
      ref={direction === 'previous' ? previous : next}
      size="xs" label={label(direction)} aria-label={namedCanvasAction(label(direction), title, isZh)}
      icon={direction === 'previous' ? <ChevronLeft className="h-2.5 w-2.5" /> : <ChevronRight className="h-2.5 w-2.5" />}
      disabled={atBoundary && !retainingOrigin}
      aria-disabled={((retainingOrigin && atBoundary) || navigation.busy || navigation.blocked) || undefined}
      className={iconClass} onClick={event => {
        event.stopPropagation();
        if (!atBoundary && !navigation.busy && !navigation.blocked) navigation.step(direction, event.currentTarget);
      }}
    />;
  };
  return (
    <div role="group" aria-label={namedCanvasAction(isZh ? '版本' : 'Revisions', title, isZh)}
      aria-busy={navigation.busy || undefined}
      className="nodrag nopan nokey pointer-events-auto relative shrink-0" onClick={event => event.stopPropagation()}
      onDoubleClick={event => event.stopPropagation()}>
      <div className={image
        ? 'flex items-center gap-0.5 rounded-full bg-black/60 px-1.5 py-0.5 font-mono text-ui-10px text-white backdrop-blur-md'
        : 'flex items-center gap-0.5 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1 py-0.5 font-mono text-ui-10px text-[var(--text-secondary)]'}>
        {renderAction('previous')}<span>v{activeVersion}</span>{renderAction('next')}
      </div>
      {outcome && <span role="alert"
        className="absolute top-full right-0 z-20 mt-0.5 whitespace-nowrap rounded border border-[var(--border-subtle)] bg-[var(--bg-elevated)] px-1.5 py-0.5 text-ui-10px text-[var(--text-primary)] shadow-sm">
        {outcome}
      </span>}
    </div>
  );
}
