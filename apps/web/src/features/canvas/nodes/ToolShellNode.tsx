import { localToolExample } from '../../../services/tool-example';
import type { GraphNode, ToolNodeKind } from '@orkeva/shared';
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
import { AssetImage } from '../../../components/ui/AssetImage';
import { editorCurrent, useEditorOrigin } from '../editorOrigin';
import { beginNewMemberOnce } from '../newMemberOnce';
import { apiClient } from '../../../services/api-client';
import { useGraphStore } from '../../../stores/graphStore';
import { useI18n } from '../../../subsystems/i18n';
import { useNotificationStore } from '../../../subsystems/notifications/notificationStore';
import {
  getNodeFrameClasses,
  NodeHoverActions,
  OmniHandles,
  type NodeHighlightState,
} from './NodePrimitives';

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
  const origin = useEditorOrigin();
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const notify = useNotificationStore((s) => s.notify);

  const cfg = node.toolConfig;
  const snap = node.toolSnapshot;
  const kind: ToolNodeKind = cfg?.toolKind ?? 'terminal';
  const meta = TOOL_META[kind];
  const Icon = meta.icon;
  const isRunning = snap?.status === 'running';

  const showWorkbench = () => {
    if (editorCurrent(origin, { node: node.id })) openToolWorkbench(node.id);
  };

  const handleRun = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeTaskId || !editorCurrent(origin, { node: node.id })) return;
    void apiClient
      .runToolNode(activeTaskId, node.id)
      .catch((err) => notify(err instanceof Error ? err.message : 'Run failed', { kind: 'error' }));
  };

  const handleStop = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!activeTaskId || !editorCurrent(origin, { node: node.id })) return;
    void apiClient.stopToolNode(activeTaskId, node.id);
  };

  const handleOpenPortInBrowser = (e: React.MouseEvent, port: number) => {
    e.stopPropagation();
    if (!activeTaskId || !editorCurrent(origin, { node: node.id })) return;
    const ticket = beginNewMemberOnce(origin, 'tool', 'browser');
    if (!ticket) return;
    const url = `http://localhost:${port}`;
    void apiClient
      .appendNode(activeTaskId, node.id, {
        title: `Browser :${port}`,
        prompt: url,
        type: 'tool',
        nodeKind: 'tool',
        edgeKind: 'produces',
        payloadMode: 'summary',
        placementHint: 'flow',
        toolConfig: { toolKind: 'browser', url, viewport: 'desktop' },
        autoRun: false,
      })
      .then(async ({ node: created }) => {
        const finished = await ticket.finish(created, id => {
          // Open before dispatch: the run can invalidate the graph itself.
          openToolWorkbench(id);
          void apiClient.runToolNode(activeTaskId, id).catch(err =>
            notify(err instanceof Error ? err.message : isZh ? '浏览器启动失败。' : 'The browser could not start.', { kind: 'error' }),
          );
        });
        if (!finished) notify(isZh
          ? '已创建浏览器节点，但未确认它仍在当前画布上，没有自动打开或运行。'
          : 'Browser node created, but its place on the current canvas could not be confirmed. It was not opened or run.',
        { kind: 'info' });
      }, err => {
        ticket.cancel();
        notify(err instanceof Error ? err.message : isZh ? '无法创建浏览器节点。' : 'Could not create browser node.', { kind: 'error' });
      });
  };

  return (
    <div
      onDoubleClick={(e) => {
        e.stopPropagation();
        showWorkbench();
      }}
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
            <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
              {node.title}
            </div>
            <div className="flex items-center gap-1.5 font-mono text-[10px] text-[var(--text-muted)]">
              <span>{isZh ? meta.zh : meta.en}</span>
              {snap?.httpStatus != null && (
                <span className={snap.httpStatus < 400 ? 'text-emerald-500' : 'text-rose-500'}>
                  · HTTP {snap.httpStatus}
                </span>
              )}
              {snap?.latencyMs != null && <span>· {snap.latencyMs}ms</span>}
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {isRunning ? (
            <button
              type="button"
              onClick={handleStop}
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md bg-rose-500/15 text-rose-500 hover:bg-rose-500/25"
            >
              <Square className="h-2.5 w-2.5 fill-current" />
            </button>
          ) : (
            <button
              type="button"
              onClick={handleRun}
              className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md bg-[var(--bg-elevated)] text-[var(--text-primary)] hover:bg-[var(--bg-active)]"
            >
              <Play className="h-2.5 w-2.5 fill-current" />
            </button>
          )}
          <button
            type="button"
            onClick={showWorkbench}
            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
          >
            <Maximize2 className="h-3 w-3" />
          </button>
        </div>
      </div>

      {/* Live Thumbnail Body */}
      <div className="space-y-2 px-3.5 pb-2.5">
        {kind === 'terminal' && (
          <>
            {snap?.ports && snap.ports.length > 0 && (
              <div className="flex flex-wrap gap-1">
                {snap.ports.map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={(e) => handleOpenPortInBrowser(e, p)}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 font-mono text-[10px] text-sky-500 hover:bg-sky-500/20"
                  >
                    <Globe className="h-2.5 w-2.5" />
                    <span>:{p}</span>
                  </button>
                ))}
              </div>
            )}
            <pre className="max-h-[96px] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2 font-mono text-[10px] leading-[1.45] text-[var(--text-secondary)]">
              {(snap?.logTail?.slice(-5).join('\n') ||
                (cfg?.command ? `$ ${cfg.command}` : isZh ? '双击打开交互终端…' : 'Double-click to open terminal…'))}
            </pre>
          </>
        )}

        {kind === 'browser' && (
          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[10px] text-[var(--text-muted)]">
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
                <span className="truncate text-[11.5px] font-medium text-[var(--text-primary)]">
                  {snap?.pageTitle || cfg?.url || 'localhost'}
                </span>
                <span className="text-[10.5px] text-[var(--text-muted)]">
                  {isZh ? '双击进入实时交互浏览器' : 'Double-click to open live browser'}
                </span>
              </div>
            )}
          </div>
        )}

        {kind === 'http_client' && (
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2 py-1 font-mono text-[10.5px]">
              <span className="font-semibold text-violet-500">{cfg?.method ?? 'GET'}</span>
              <span className="truncate text-[var(--text-secondary)]">
                {cfg?.url || localToolExample()}
              </span>
            </div>
            {snap?.responsePreview && (
              <pre className="max-h-[76px] overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2 font-mono text-[10px] text-[var(--text-secondary)]">
                {snap.responsePreview.slice(0, 320)}
              </pre>
            )}
          </div>
        )}

        {kind === 'database' && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-2.5 py-1 font-mono text-[10.5px] text-[var(--text-secondary)]">
              <span className="truncate">{cfg?.dbPath || 'orkeva.db'}</span>
              {snap?.tables && (
                <span className="shrink-0 text-[var(--text-muted)]">{snap.tables.length} tables</span>
              )}
            </div>
            {snap?.columns && snap.rows ? (
              <div className="overflow-hidden rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-1.5 font-mono text-[9.5px] text-[var(--text-secondary)]">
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
              <div className="text-[11px] text-[var(--text-muted)]">
                {isZh ? '双击浏览表结构与执行 SQL' : 'Double-click to inspect schema & query SQL'}
              </div>
            )}
          </div>
        )}

        {kind === 'live_preview' && (
          <div className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)] p-2.5 text-center text-[11px] text-[var(--text-secondary)]">
            {cfg?.previewFormat?.toUpperCase() ?? 'HTML'} ·{' '}
            {isZh ? '双击展开交互预览沙箱' : 'Double-click to open preview sandbox'}
          </div>
        )}

        {snap?.error && (
          <div className="truncate rounded-md border border-rose-500/25 bg-rose-500/8 px-2 py-1 font-mono text-[10px] text-rose-500">
            {snap.error}
          </div>
        )}
      </div>

      {/* Footer */}
      <div className="flex items-center justify-between rounded-b-2xl border-t border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 py-1.5">
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            showWorkbench();
          }}
          className="cursor-pointer font-mono text-[10.5px] font-medium text-[var(--accent)] hover:underline"
        >
          {isZh ? '打开交互工作台' : 'Open workbench'}
        </button>
        <NodeHoverActions node={node} />
      </div>
    </div>
  );
}
