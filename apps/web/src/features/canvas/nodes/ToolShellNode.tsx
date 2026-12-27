import { useRef, useState, type MouseEvent } from 'react';
import { localToolExample } from '../../../services/tool-example';
import { databaseObservationState, type GraphNode, type ToolNodeKind } from '@orkeva/shared';
import { useDatabaseFingerprints } from '../use-database-observation';
import {
  AlertCircle,
  Database,
  Eye,
  Globe,
  Maximize2,
  Play,
  Send,
  Square,
  Terminal,
} from 'lucide-react';
import { ActionButton, IconButton } from '../../../components/ui/ActionButton';
import { AssetImage } from '../../../components/ui/AssetImage';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useI18n } from '../../../subsystems/i18n';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import { httpResponseResult, httpResponseStateText, httpResponseMetaText, httpResultHasRecord } from '../http-response-state';
import { namedCanvasAction, useCanvasNodeActionTarget } from '../node-action-target';
import {
  getNodeFrameClasses,
  NodeHoverActions,
  OmniHandles,
  type NodeHighlightState,
} from './NodePrimitives';
import { canRunCanvasTool, useCanvasNodeAction } from './use-canvas-node-action';
import { canvasTerminalPortKey, captureCanvasTerminalPort, isCanvasTerminalPortCurrent, openCanvasTerminalPort } from './canvas-terminal-port';

interface Props {
  node: GraphNode;
  highlightState: NodeHighlightState;
  isShaking: boolean;
}

const TOOL_META: Record<
  ToolNodeKind,
  { zh: string; en: string; color: string; icon: typeof Terminal }
> = {
  terminal: { zh: '实时终端', en: 'Terminal', color: '#10b981', icon: Terminal },
  browser: { zh: '内置浏览器', en: 'Browser', color: '#38bdf8', icon: Globe },
  http_client: { zh: '接口调试', en: 'HTTP Client', color: '#8b5cf6', icon: Send },
  database: { zh: '数据库', en: 'Database', color: '#f59e0b', icon: Database },
  live_preview: { zh: '渲染沙箱', en: 'Live Preview', color: '#ec4899', icon: Eye },
};

/**
 * 60fps Live Thumbnail Shell for Orkeva's 5 Interactive Software Tool Nodes:
 * Keeps canvas panning silky smooth while surfacing live status, ports, errors & previews;
 * double-click or click the open button to launch the Full Interactive Tool Workbench.
 */
export function ToolShellNode({ node, highlightState, isShaking }: Props) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const workbenchLabel = isZh ? '打开交互工作台' : 'Open workbench';
  const runLabel = isZh ? '运行工具' : 'Run tool';
  const stopLabel = isZh ? '停止工具' : 'Stop tool';
  const target = useCanvasNodeActionTarget(node, isZh);
  const name = (action: string) => namedCanvasAction(action, target, isZh);
  const workbenchTargetLabel = name(workbenchLabel);
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const openWorkbench = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation();
    openToolWorkbench(node.id);
  };
  const notify = useNotificationStore((s) => s.notify);
  const portLeases = useRef(new Set<string>());
  const [busyPorts, setBusyPorts] = useState<ReadonlySet<string>>(new Set());

  const cfg = node.toolConfig;
  const snap = node.toolSnapshot;
  const kind: ToolNodeKind = cfg?.toolKind ?? 'terminal';
  const dbGraphId = useGraphStore(s => kind === 'database' ? s.graph?.id : undefined);
  const dbGraphCreatedAt = useGraphStore(s => kind === 'database' ? s.graph?.createdAt : undefined);
  const dbRepo = useGraphStore(s => kind === 'database' ? s.graph?.repoPath ?? '' : '');
  const dbHashes = useDatabaseFingerprints(cfg?.dbPath ?? '', cfg?.sql ?? '', dbRepo, node.meta?.worktreePath, node.meta?.forkRootId, kind === 'database');
  const dbState = databaseObservationState(snap,
    activeTaskId && dbGraphId && dbGraphCreatedAt !== undefined ? {
      taskId: activeTaskId, graphId: dbGraphId, graphCreatedAt: dbGraphCreatedAt, nodeId: node.id,
    } : undefined, dbHashes.target, dbHashes.query);
  const meta = TOOL_META[kind];
  const Icon = meta.icon;
  const stop = useCanvasNodeAction(node.id, 'stop', isZh);
  const run = useCanvasNodeAction(node.id, 'run', isZh);
  const showStop = stop.pending || (!run.pending && snap?.status === 'running');
  const pending = run.pending || stop.pending;
  const httpRecorded = kind === 'http_client' ? httpResponseResult(snap) : undefined;
  const httpResult = run.pending && httpRecorded?.kind === 'idle' ? { kind: 'running' as const } : httpRecorded;
  const httpMeta = httpResult && httpResponseMetaText(httpResult);
  const unavailable = !activeTaskId || (!showStop && !canRunCanvasTool(node));

  const handleRunToggle = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (pending || unavailable) return;
    if (showStop) stop.run(target);
    else run.run(target);
  };

  const handleOpenPortInBrowser = (e: MouseEvent<HTMLButtonElement>, port: number) => {
    e.stopPropagation();
    const state = useGraphStore.getState();
    const opening = captureCanvasTerminalPort(state, node.id, port);
    if (!opening) return;
    const key = canvasTerminalPortKey(opening);
    if (portLeases.current.has(key)) return;
    const source = e.currentTarget;
    const doc = source.ownerDocument;
    const ownedFocus = doc.activeElement === source;
    portLeases.current.add(key);
    setBusyPorts(new Set(portLeases.current));
    void openCanvasTerminalPort(opening, {
      read: useGraphStore.getState,
      ownsFocus: () => source.isConnected && doc.hasFocus() && (!ownedFocus || doc.activeElement === source),
      api: apiClient,
      reconcile: () => useGraphStore.getState().syncActiveTaskSilently(),
      show: openToolWorkbench,
    }).then(result => {
      if (result === 'failed' && isCanvasTerminalPortCurrent(opening, useGraphStore.getState())) {
        notify(name(isZh ? `无法查看端口 ${port}` : `Could not view port ${port}`), { kind: 'error', announce: true });
      }
    }).finally(() => {
      portLeases.current.delete(key);
      setBusyPorts(new Set(portLeases.current));
    });
  };

  return (
    <div
      className={`orkeva-node-grow group relative w-[348px] rounded-2xl border bg-[var(--bg-panel)] shadow-xs transition-all duration-180 ${getNodeFrameClasses(
        node,
        highlightState,
        isShaking,
      )}`}
    >
      <div
        className="absolute top-3 bottom-3 left-0 w-[3px] rounded-r-full"
        style={{ backgroundColor: meta.color }}
      />
      <OmniHandles />

      {/* Header */}
      <div className="flex items-center justify-between gap-2 px-3.5 pt-3 pb-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            style={{ color: meta.color }}
            className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
          >
            <Icon className="h-3.5 w-3.5" />
          </span>
          <div className="min-w-0">
            <div className="truncate text-ui-12-5px font-semibold text-[var(--text-primary)]">
              {node.title}
            </div>
            <div className="flex items-center gap-1.5 font-mono text-ui-10px text-[var(--text-muted)]">
              <span>{isZh ? meta.zh : meta.en}</span>
              {httpResult ? (httpMeta && <span className={httpResult.kind === 'failed' ? 'text-rose-500' :
                httpResult.kind === 'empty' || httpResult.kind === 'body' ? 'text-emerald-500' : 'text-[var(--text-muted)]'}>
                · {httpMeta}
              </span>) : <>
                {snap?.httpStatus != null && (
                  <span className={snap.httpStatus < 400 ? 'text-emerald-500' : 'text-rose-500'}>
                    · HTTP {snap.httpStatus}
                  </span>
                )}
                {snap?.latencyMs != null && <span>· {snap.latencyMs}ms</span>}
              </>}
            </div>
          </div>
        </div>

        <div role="group" aria-label={name(isZh ? '工具操作' : 'Tool actions')}
          className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {/* Keep the same native control focused while an action changes the tool state. */}
          <IconButton
            size="xs"
            tone={showStop ? 'danger' : 'accent'}
            disabled={unavailable && !pending}
            aria-busy={pending || undefined}
            aria-disabled={pending || undefined}
            label={showStop ? stopLabel : runLabel}
            aria-label={name(showStop ? stopLabel : runLabel)}
            icon={showStop ? <Square className="h-2.5 w-2.5 fill-current" /> : <Play className="h-2.5 w-2.5 fill-current" />}
            onClick={handleRunToggle}
          />
          <IconButton
            size="xs"
            label={workbenchTargetLabel}
            icon={<Maximize2 className="h-3 w-3" />}
            onClick={openWorkbench}
          />
        </div>
      </div>

      {/* Live Thumbnail Body */}
      <div className="space-y-2 px-3.5 pb-2.5">
        {kind === 'terminal' && (
          <>
            {snap?.ports && snap.ports.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {snap.ports.map((port) => {
                  const opening = captureCanvasTerminalPort(useGraphStore.getState(), node.id, port);
                  const busy = !!opening && busyPorts.has(canvasTerminalPortKey(opening));
                  const label = isZh ? `在浏览器查看端口 ${port}` : `View port ${port} in browser`;
                  return <ActionButton key={port} variant="plain" size="xs" label={label} aria-label={name(label)}
                    aria-busy={busy || undefined} aria-disabled={busy || undefined}
                    onClick={(event) => handleOpenPortInBrowser(event, port)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 font-mono text-ui-10px text-sky-500 hover:bg-sky-500/20">
                    <Globe aria-hidden="true" className="h-2.5 w-2.5" />
                    <span>:{port}</span>
                  </ActionButton>;
                })}
              </div>
            )}
            <pre className="max-h-[96px] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2 font-mono text-ui-10px leading-[1.45] text-[var(--text-secondary)]">
              {(snap?.logTail?.slice(-5).join('\n') ||
                (cfg?.command ? `$ ${cfg.command}` : isZh ? '双击打开交互终端…' : 'Double-click to open terminal…'))}
            </pre>
          </>
        )}

        {kind === 'browser' && (
          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-ui-10px text-[var(--text-muted)]">
              <span className="truncate">{cfg?.url || localToolExample()}</span>
              {(snap?.consoleErrors?.length ?? 0) > 0 && (
                <span className="inline-flex shrink-0 items-center gap-1 text-rose-500">
                  <AlertCircle className="h-2.5 w-2.5" />
                  {snap!.consoleErrors.length}
                </span>
              )}
            </div>
            {snap?.screenshotUrl ? (
              <AssetImage src={snap.screenshotUrl} alt={node.title} className="max-h-[140px] w-full object-cover" />
            ) : (
              <div className="flex h-[84px] flex-col items-center justify-center gap-1 px-3 text-center">
                <span className="truncate text-ui-11-5px font-medium text-[var(--text-primary)]">
                  {snap?.pageTitle || cfg?.url || 'localhost'}
                </span>
                <span className="text-ui-10-5px text-[var(--text-muted)]">
                  {isZh ? '双击进入实时交互浏览器' : 'Double-click to open live browser'}
                </span>
              </div>
            )}
          </div>
        )}

        {kind === 'http_client' && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-ui-10-5px">
              <span className="font-semibold text-violet-500">{cfg?.method ?? 'GET'}</span>
              <span className="truncate text-[var(--text-secondary)]">
                {cfg?.url || localToolExample()}
              </span>
            </div>
            {httpResult && <>
              {httpResultHasRecord(httpResult) && <div className="text-ui-10px text-[var(--text-muted)]">
                {httpResult.kind === 'failed' ? (isZh ? '上次请求结果' : 'Last request result') :
                  (isZh ? '上次记录的响应' : 'Last recorded response')}
              </div>}
              {run.pending && httpResultHasRecord(httpResult) && <div className="text-ui-10px text-[var(--text-muted)]">
                {isZh ? '请求处理中… 暂显示上次记录。' : 'Request in progress… Showing the previous record.'}
              </div>}
              {httpResponseStateText(httpResult, isZh) && <div className="text-ui-10px text-[var(--text-secondary)]">
                {httpResponseStateText(httpResult, isZh)}
              </div>}
              {(httpResult.kind === 'body' || (httpResult.kind === 'unconfirmed' && httpResult.preview !== undefined)) && (
                <pre className="max-h-[76px] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2 font-mono text-ui-10px text-[var(--text-secondary)]">
                  {(httpResult.kind === 'body' ? httpResult.body : httpResult.preview ?? '').slice(0, 320)}
                </pre>
              )}
            </>}
          </div>
        )}

        {kind === 'database' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 font-mono text-ui-10-5px text-[var(--text-secondary)]">
              <span className="truncate">{cfg?.dbPath || 'orkeva.db'}</span>
              {dbState.canPreviewTable && snap?.tables && (
                <span className="shrink-0 text-[var(--text-muted)]">{isZh ? `${snap.tables.length} 张表` : `${snap.tables.length} tables`}</span>
              )}
            </div>
            {(snap?.columns || snap?.tables || snap?.error) && !dbState.sameQuery &&
              <div className="text-ui-10-5px text-[var(--text-muted)]">{isZh ? '先前结果，当前查询未确认' : 'Previous results, current query unconfirmed'}</div>}
            {snap?.columns && snap.rows ? (
              <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-1.5 font-mono text-ui-9-5px text-[var(--text-secondary)]">
                <div className="truncate font-semibold text-[var(--text-primary)]">
                  {snap.columns.slice(0, 4).join(' | ')}
                </div>
                {snap.rows.slice(0, 3).map((r, i) => (
                  <div key={i} className="truncate opacity-80">
                    {r.slice(0, 4).map((v) => String(v ?? '')).join(' | ')}
                  </div>
                ))}
              </div>
            ) : (
              <div className="text-ui-11px text-[var(--text-muted)]">
                {isZh ? '双击浏览表结构与执行 SQL' : 'Double-click to inspect schema & query SQL'}
              </div>
            )}
          </div>
        )}

        {kind === 'live_preview' && (
          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5 text-center text-ui-11px text-[var(--text-secondary)]">
            {cfg?.previewFormat?.toUpperCase() ?? 'HTML'} ·{' '}
            {isZh ? '双击展开交互预览沙箱' : 'Double-click to open preview sandbox'}
          </div>
        )}

        {snap?.error && (
          <div className="truncate rounded-md border border-rose-500/25 bg-rose-500/8 px-2 py-1 font-mono text-ui-10px text-rose-500">
            {snap.error}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between rounded-b-2xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <ActionButton
          variant="plain"
          size="auto"
          label={workbenchTargetLabel}
          aria-label={workbenchTargetLabel}
          onClick={openWorkbench}
          className="cursor-pointer font-mono text-ui-10-5px font-medium text-[var(--accent)] hover:underline"
        >
          {workbenchLabel}
        </ActionButton>
        <NodeHoverActions node={node} />
      </div>
    </div>
  );
}
