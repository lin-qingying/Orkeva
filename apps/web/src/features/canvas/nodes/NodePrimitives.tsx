import { Handle, Position } from '@xyflow/react';
import {
  AlertTriangle,
  BookOpen,
  Box,
  Check,
  Code2,
  Compass,
  FileEdit,
  FilePlus2,
  FileText,
  Film,
  FlaskConical,
  FolderCog,
  FolderSearch,
  FolderTree,
  GitBranch,
  GitFork,
  GitMerge,
  Globe,
  History,
  Image as ImageIcon,
  Info,
  Layers,
  Loader2,
  Map as MapIcon,
  Music,
  Network,
  PenTool,
  Play,
  Plug,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Target,
  Terminal,
  Wrench,
  X,
} from 'lucide-react';
import type { GraphNode, NodeType } from '@orkeva/shared';
import { ActionButton, IconButton } from '../../../components/ui/ActionButton';
import { useCanvasGuardConsent } from './canvas-guard-consent';
import { useGraphStore } from '../../../stores/graphStore';
import { useI18n } from '../../../subsystems/i18n';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import { captureReviewStartAttempt, isCurrentStartVisit, rerunWithReviewInputFeedback } from '../../inspector/review-document-start-notice';
import { namedCanvasAction, useCanvasNodeActionTarget } from '../node-action-target';
import { formatDuration } from '../theme';
import { useCanvasNodeAction } from './use-canvas-node-action';

export type NodeHighlightState =
  | 'normal'
  | 'selected'
  | 'direct-upstream'
  | 'ancestor'
  | 'dimmed';

export function OmniHandles({ hideTarget = false }: { hideTarget?: boolean }) {
  return (
    <>
      {!hideTarget && <Handle type="target" position={Position.Left} className="!-left-[4px]" />}
      <Handle type="source" position={Position.Right} className="!-right-[4px]" />
      <Handle
        id="top"
        type="source"
        position={Position.Top}
        className="!-top-[4px] opacity-0 transition-opacity group-hover:opacity-100"
      />
      <Handle
        id="bottom"
        type="source"
        position={Position.Bottom}
        className="!-bottom-[4px] opacity-0 transition-opacity group-hover:opacity-100"
      />
    </>
  );
}

export function NodeRoleIcon({ type, className = 'h-3.5 w-3.5' }: { type: NodeType; className?: string }) {
  switch (type) {
    case 'goal':
      return <Target className={className} strokeWidth={1.75} />;
    case 'explore':
      return <Compass className={className} strokeWidth={1.75} />;
    case 'plan':
      return <MapIcon className={className} strokeWidth={1.75} />;
    case 'decision':
      return <GitFork className={className} strokeWidth={1.75} />;
    case 'code':
      return <Code2 className={className} strokeWidth={1.75} />;
    case 'test':
      return <FlaskConical className={className} strokeWidth={1.75} />;
    case 'shell':
      return <Terminal className={className} strokeWidth={1.75} />;
    case 'docs':
      return <BookOpen className={className} strokeWidth={1.75} />;
    case 'verify':
      return <ShieldCheck className={className} strokeWidth={1.75} />;
    case 'review':
      return <Search className={className} strokeWidth={1.75} />;
    case 'fix':
      return <Wrench className={className} strokeWidth={1.75} />;
    case 'merge':
      return <GitMerge className={className} strokeWidth={1.75} />;
    case 'external':
      return <Plug className={className} strokeWidth={1.75} />;
    case 'write':
      return <PenTool className={className} strokeWidth={1.75} />;
    case 'image_gen':
      return <ImageIcon className={className} strokeWidth={1.75} />;
    case 'video_gen':
      return <Film className={className} strokeWidth={1.75} />;
    case 'audio_gen':
      return <Music className={className} strokeWidth={1.75} />;
    case 'artifact':
      return <Layers className={className} strokeWidth={1.75} />;
    case 'tool':
      return <Terminal className={className} strokeWidth={1.75} />;
    case 'group':
      return <Box className={className} strokeWidth={1.75} />;
  }
}

export function ToolVectorIcon({ tool, className = 'h-3 w-3' }: { tool: string; className?: string }) {
  if (tool.startsWith('mcp_')) return <Plug className={className} strokeWidth={1.75} />;
  switch (tool) {
    case 'list_dir':
      return <FolderTree className={className} strokeWidth={1.75} />;
    case 'find_files':
      return <FolderSearch className={className} strokeWidth={1.75} />;
    case 'manage_file':
      return <FolderCog className={className} strokeWidth={1.75} />;
    case 'search_code':
      return <Search className={className} strokeWidth={1.75} />;
    case 'read_file':
      return <FileText className={className} strokeWidth={1.75} />;
    case 'write_file':
      return <FilePlus2 className={className} strokeWidth={1.75} />;
    case 'edit_file':
      return <FileEdit className={className} strokeWidth={1.75} />;
    case 'git_inspect':
      return <GitBranch className={className} strokeWidth={1.75} />;
    case 'git_checkpoint':
      return <History className={className} strokeWidth={1.75} />;
    case 'project_info':
      return <Info className={className} strokeWidth={1.75} />;
    case 'run_shell':
      return <Terminal className={className} strokeWidth={1.75} />;
    case 'http_fetch':
      return <Globe className={className} strokeWidth={1.75} />;
    case 'propose_subnodes':
      return <Network className={className} strokeWidth={1.75} />;
    default:
      return <Wrench className={className} strokeWidth={1.75} />;
  }
}

export function getNodeFrameClasses(
  node: Pick<GraphNode, 'status'>,
  highlightState: NodeHighlightState,
  isShaking: boolean,
): string {
  const isRunning = node.status === 'running';
  const isFailed = node.status === 'failed';
  const isStale = node.status === 'stale';
  const isWaitingGuard = node.status === 'waiting_guard';

  let border = 'border-[var(--border-default)] hover:border-[var(--border-strong)]';
  if (isFailed) border = 'border-rose-500/75';
  else if (isStale) border = 'border-amber-500/65';
  else if (isWaitingGuard) border = 'border-amber-500/80';
  else if (highlightState === 'direct-upstream') {
    border = 'border-sky-500/75 ring-1 ring-sky-500/25';
  }

  const opacity = highlightState === 'dimmed' ? 'opacity-35 saturate-50' : 'opacity-100';
  const selection = highlightState === 'selected' ? 'orkeva-node-selected' : '';
  // Status owns the inner border; selection and keyboard focus have separate outlines.
  return `${border} ${opacity} ${selection} ${isRunning ? 'orkeva-breathe' : ''} ${isShaking ? 'orkeva-shake' : ''}`;
}

export function NodeStatusIndicator({ node }: { node: GraphNode }) {
  const { t } = useI18n();
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      <span className="sr-only">{t(`node.status.${node.status}`)}</span>
      {node.durationMs != null && node.status !== 'running' && (
        <span className="tabular-nums font-mono text-ui-10px text-[var(--text-muted)]">
          {formatDuration(node.durationMs)}
        </span>
      )}
      {node.status === 'running' && (
        <Loader2 className="h-3.5 w-3.5 motion-safe:animate-spin text-[var(--accent)]" />
      )}
      {node.status === 'completed' && (
        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-emerald-500/15 text-emerald-500">
          <Check className="h-2.5 w-2.5 stroke-[2.5]" />
        </span>
      )}
      {node.status === 'failed' && (
        <span className="flex h-4 w-4 items-center justify-center rounded-full bg-rose-500/15 text-rose-500">
          <X className="h-2.5 w-2.5 stroke-[2.5]" />
        </span>
      )}
      {node.status === 'pending' && <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />}
      {node.status === 'stale' && <AlertTriangle className="h-3.5 w-3.5 text-amber-500" />}
      {node.status === 'waiting_guard' && <ShieldAlert className="h-3.5 w-3.5 text-amber-500" />}
    </div>
  );
}

export function NodeHoverActions({ node }: { node: GraphNode }) {
  const { t, locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const openNodeComposer = useGraphStore((s) => s.openNodeComposer);
  const notify = useNotificationStore((s) => s.notify);
  const target = useCanvasNodeActionTarget(node, isZh);
  const name = (action: string) => namedCanvasAction(action, target, isZh);
  const fork = useCanvasNodeAction(node.id, 'fork', isZh);

  if (!activeTaskId) return null;

  // XYFlow's nokey boundary keeps native button keys out of canvas selection and movement.
  return (
    <div role="group" aria-label={name(isZh ? '节点操作' : 'Node actions')}
      className="nodrag nopan nokey orkeva-node-hover-actions flex shrink-0 items-center gap-0.5">
      {node.type !== 'goal' && (
        <IconButton
          size="xs" touchTarget="comfortable"
          label={t('canvas.rerun')} aria-label={name(t('canvas.rerun'))}
          icon={<Play className="h-3 w-3" />}
          onClick={(e) => {
            e.stopPropagation();
            const scope = captureReviewStartAttempt(activeTaskId, useGraphStore.getState().graph);
            void rerunWithReviewInputFeedback(activeTaskId, node.id, scope, isZh).then((accepted) => {
              if (accepted && isCurrentStartVisit(scope)) notify(`${isZh ? '已请求重跑' : 'Rerun requested'} · ${node.title}`);
            });
          }}
        />
      )}
      <IconButton
        size="xs" touchTarget="comfortable"
        label={t('canvas.fork')} aria-label={name(t('canvas.fork'))}
        aria-disabled={fork.pending || undefined}
        aria-busy={fork.pending || undefined}
        icon={<GitBranch className="h-3 w-3" />}
        onClick={(e) => {
          e.stopPropagation();
          fork.run(target);
        }}
      />
      <IconButton
        size="xs" touchTarget="comfortable"
        label={t('canvas.append')} aria-label={name(t('canvas.append'))}
        icon={<Plus className="h-3 w-3" />}
        onClick={(e) => {
          e.stopPropagation();
          openNodeComposer({
            mode: 'append',
            parentNodeId: node.id,
            defaultType: node.type === 'verify' ? 'fix' : node.type === 'explore' ? 'code' : 'verify',
            defaultPayloadMode:
              node.type === 'code' || node.type === 'test' || node.type === 'fix'
                ? 'diff'
                : node.type === 'verify'
                  ? 'error'
                  : 'summary',
          });
        }}
      />
    </div>
  );
}

export function ActiveToolBubble({ node }: { node: GraphNode }) {
  const activeTool = node.activeTools[node.activeTools.length - 1];
  if (node.status !== 'running' || !activeTool) return null;

  return (
    <div
      key={activeTool.callId}
      className="orkeva-bubble-pop pointer-events-none absolute -right-2 -bottom-3.5 z-20 flex max-w-[236px] items-center gap-1.5 rounded-full border border-[var(--border-default)] bg-[var(--bg-panel)] px-2.5 py-1 text-ui-10-5px text-[var(--text-primary)] shadow-[var(--shadow-popover)]"
    >
      <ToolVectorIcon tool={activeTool.tool} className="h-3 w-3 shrink-0 text-[var(--accent)]" />
      <span className="truncate font-mono">{activeTool.argsSummary}</span>
    </div>
  );
}

export function InlineGuardStrip({ node }: { node: GraphNode }) {
  const { t, locale } = useI18n();
  const choice = useCanvasGuardConsent(node.id, node.guardRequest);
  if (node.status !== 'waiting_guard' || !node.guardRequest) return null;
  const { action, reason } = node.guardRequest;
  const zh = locale === 'zh-CN';
  return (
    <div role="group" aria-label={t('canvas.guardTitle')} className="nodrag nopan nokey mt-2 rounded-lg border border-amber-500/35 bg-amber-500/10 p-2"
      onClick={event => event.stopPropagation()}>
      <div className="mb-1 text-ui-10-5px font-medium text-amber-500">{t('canvas.guardTitle')}</div>
      <div className="mb-2 break-all font-mono text-ui-10px text-[var(--text-primary)]">
        {action}
        <div className="text-[var(--text-secondary)]">{reason}</div>
      </div>
      <div className="flex gap-1.5">
        {[true, false].map(approved => {
          const label = t(approved ? 'canvas.guardAllow' : 'canvas.guardDeny');
          return <ActionButton key={label} label={label} variant="plain" size="auto" tooltip={false}
            aria-disabled={!choice.available || undefined} aria-busy={choice.phase === 'pending' || undefined}
            onClick={() => { void choice.decide(approved); }}
            className={'flex-1 cursor-pointer rounded px-2 py-1 text-ui-10-5px font-medium aria-disabled:cursor-default aria-disabled:opacity-60 ' +
              (approved ? 'bg-emerald-500/20 text-emerald-600 dark:text-emerald-300 hover:bg-emerald-500/30' :
                'bg-rose-500/20 text-rose-600 dark:text-rose-300 hover:bg-rose-500/30')}>{label}</ActionButton>;
        })}
      </div>
      {choice.phase === 'failed' && <p role="alert" className="mt-1 text-xs">
        {zh ? '未能确认这次选择。请核对请求后重试。' : 'Could not confirm this choice. Review the request before retrying.'}</p>}
      {choice.phase === 'submitted' && <p role="status" className="mt-1 text-xs">
        {zh ? '选择已提交，正在等待画布更新。' : 'Choice submitted. Waiting for the canvas to update.'}</p>}
    </div>
  );
}
