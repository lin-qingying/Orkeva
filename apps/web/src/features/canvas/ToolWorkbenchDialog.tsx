import { confirmedPortBrowser, portBrowserRequest } from './nodes/canvas-terminal-port';
import { tablePreviewQuery } from './tool-workbench-session';
import { useDatabaseFingerprints } from './use-database-observation';
import { localToolExample } from '../../services/tool-example';
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { BROWSER_VIEWPORT_PRESETS, capturedBrowserFix, ownedBrowserObservation, databaseObservationState, databaseTargetFingerprint, databaseQueryFingerprint, ownedDatabaseObservation, type DatabaseExecutionExpectation, type BrowserViewport, type GraphNode, type ToolNodeConfig } from '@orkeva/shared';
import {
  AlertCircle,
  Database,
  Eye,
  Globe,
  Monitor,
  Play,
  RefreshCw,
  Send,
  Smartphone,
  Square,
  Tablet,
  Terminal,
  Wrench,
} from 'lucide-react';
import { createActionLeases } from '../../components/ui/action-leases';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { AssetImage } from '../../components/ui/AssetImage';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Input, Textarea } from '../../components/ui/Input';
import { FieldRow } from '../../components/ui/SectionCard';
import { Select } from '../../components/ui/Select';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import { BrowserPreviewPane } from './BrowserPreviewPane';
import { useFixedEditorConfirmation } from '../../components/ui/use-fixed-editor-confirmation';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { namedCanvasAction, useCanvasNodeActionTarget } from './node-action-target';
import { useCanvasNodeAction } from './nodes/use-canvas-node-action';
import {
  httpResponseResult, httpResponseStateText, httpResponseMetaText, httpResultHasRecord,
  httpRequestIdentity, httpSnapshotIdentity, httpTerminalReceipt, httpReceiptOwner, ownsHttpReceipt,
  type HttpResponseResult, type HttpReceiptOwner,
} from './http-response-state';
import {
  acceptedTerminalInput, confirmedFixNode, currentToolWorkbenchNode, runningTerminalSession,
  sameWorkbenchRuntime, settleTerminalInputDraft, workbenchLeaseKey, type TerminalInputDraft, type ToolWorkbenchOpening,
} from './tool-workbench-session';

const workbenchLeases = createActionLeases();
const noPendingWorkbenchAction = () => false;

function useWorkbenchBusy(key: string) {
  return useSyncExternalStore(workbenchLeases.subscribe, () => workbenchLeases.busy(key), noPendingWorkbenchAction);
}

type TerminalInputState = Readonly<{
  sessionId: string | undefined;
  draft: TerminalInputDraft;
  feedback?: 'failed' | 'sent';
}>;

function emptyTerminalInput(sessionId: string | undefined): TerminalInputState {
  return { sessionId, draft: { text: '' } };
}

function TerminalInput({ opening, title, sessionId, running }: {
  opening: ToolWorkbenchOpening;
  title: string;
  sessionId: string | undefined;
  running: boolean;
}) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const stdinId = useId();
  const feedbackId = useId();
  const [stored, setInput] = useState(() => emptyTerminalInput(sessionId));
  const input = stored.sessionId === sessionId ? stored : emptyTerminalInput(sessionId);
  // Rotate the draft in the same render as session authority, keeping the real
  // input element and focus if one running session is replaced directly.
  if (input !== stored) setInput(input);
  const mounted = useRef(false);
  const leaseKey = workbenchLeaseKey(opening, 'stdin', sessionId);
  const pending = useWorkbenchBusy(leaseKey);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const send = async () => {
    const live = currentToolWorkbenchNode(opening, useGraphStore.getState());
    const submitted = input.draft;
    if (!sessionId || runningTerminalSession(live) !== sessionId || !submitted.text.trim()) return;
    const release = workbenchLeases.begin(leaseKey);
    if (!release) return;
    setInput(current => current.sessionId === sessionId ? { ...current, feedback: undefined } : current);
    try {
      let accepted = false;
      try {
        accepted = acceptedTerminalInput(
          await apiClient.sendToolInput(opening.visit.taskId, opening.nodeId, sessionId, submitted.text),
        );
      } catch {
        // Do not leak backend detail or treat a transport error as delivery.
      }
      const stillLive = currentToolWorkbenchNode(opening, useGraphStore.getState());
      if (!mounted.current || stillLive?.toolSnapshot?.sessionId !== sessionId) return;
      setInput(current => current.sessionId === sessionId ? {
        ...current,
        draft: settleTerminalInputDraft(current.draft, submitted, accepted),
        feedback: accepted ? 'sent' : 'failed',
      } : current);
    } finally {
      release();
    }
  };

  const label = (en: string, zh: string) => namedCanvasAction(isZh ? zh : en, title, isZh);
  const feedback = input.feedback;
  const feedbackText = pending ? label('Sending terminal input', '正在发送终端输入')
    : feedback === 'failed' ? label('Could not send terminal input', '无法发送终端输入')
    : feedback === 'sent' ? label('Terminal input sent', '已发送终端输入') : undefined;

  return <div className="border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2.5">
    <div className="flex items-center gap-2">
      <label htmlFor={stdinId} className="shrink-0 text-ui-11px text-[var(--text-secondary)]">
        {isZh ? '终端输入' : 'Terminal input'}
      </label>
      <Input id={stdinId} mono value={input.draft.text} aria-busy={pending || undefined}
        aria-describedby={feedbackText ? feedbackId : undefined}
        onChange={event => {
          setInput({ sessionId, draft: { text: event.currentTarget.value } });
        }}
        onCommit={() => void send()}
        placeholder={running
          ? (isZh ? '向运行中的终端发送输入…' : 'Send stdin to running process…')
          : (isZh ? '进程未运行，请先点击上方运行' : 'Start process first to send input')}
        disabled={!running} />
    </div>
    {feedbackText && <p id={feedbackId} role={feedback === 'failed' && !pending ? 'alert' : 'status'}
      className={`mt-1 break-words text-ui-11px ${feedback === 'failed' && !pending ? 'text-rose-500' : 'text-[var(--text-muted)]'}`}>
      {feedbackText}
    </p>}
  </div>;
}

/**
 * Full Interactive Software Tool Workbench Modal:
 * Opens on double-clicking any live Tool node (`terminal` | `browser` | `http_client` | `database` | `live_preview`)
 * so humans and AI share the exact same live tool instance without cluttering or freezing the zoomed canvas.
 */
export function ToolWorkbenchDialog() {
  const taskId = useGraphStore(state => state.activeTaskId);
  const visit = useGraphStore(state => state.getTaskVisit());
  const graph = useGraphStore(state => state.graph);
  const loading = useGraphStore(state => state.loadingTask);
  const nodeId = useGraphStore(state => state.activeToolWorkbenchNodeId);
  const generation = useGraphStore(state => state.toolWorkbenchOpening);
  const node = graph?.nodes.find(item => item.id === nodeId);
  const cfg = node?.toolConfig;
  if (loading || !taskId || !graph || graph.taskId !== taskId || !node || !cfg) return null;
  const opening: ToolWorkbenchOpening = { visit: {
    taskId, visit, graphId: graph.id, graphCreatedAt: graph.createdAt,
  }, nodeId: node.id, generation, toolKind: cfg.toolKind };
  return <OpenToolWorkbench key={JSON.stringify(opening)} opening={opening} node={node} cfg={cfg} />;
}

function WorkbenchPortButton({ opening, sessionId, port, isZh, onActivate }: {
  opening: ToolWorkbenchOpening; sessionId: string | undefined; port: number; isZh: boolean; onActivate: () => void;
}) {
  const pending = useWorkbenchBusy(workbenchLeaseKey(opening, 'port', sessionId, port));
  return <ActionButton label={isZh ? `为 localhost:${port} 创建浏览器节点` : `Create browser node for localhost:${port}`}
    variant="plain" size="auto" disabled={pending} aria-busy={pending || undefined} onClick={onActivate}
    className="cursor-pointer rounded-full border border-sky-500/35 bg-sky-500/12 px-2 py-0.5 font-mono text-ui-10-5px text-sky-500 hover:bg-sky-500/20 disabled:opacity-50">
    http://localhost:{port}
  </ActionButton>;
}

type WorkbenchFeedback = Readonly<{ sessionId: string | undefined; kind: 'error' | 'success'; message: string; httpSnapshot?: string }>;

function OpenToolWorkbench({ opening, node, cfg }: {
  opening: ToolWorkbenchOpening;
  node: GraphNode;
  cfg: ToolNodeConfig;
}) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const runSqlLabel = isZh ? '执行 SQL' : 'Run SQL';
  const notify = useNotificationStore(s => s.notify);
  const activeTaskId = opening.visit.taskId;
  const snap = node.toolSnapshot;
  const liveNode = () => currentToolWorkbenchNode(opening, useGraphStore.getState());
  const close = () => { if (liveNode()) useGraphStore.getState().closeToolWorkbench(); };

  const [command, setCommand] = useState(() => cfg.command ?? '');
  const [url, setUrl] = useState(() => cfg.url ?? localToolExample());
  const [committedUrl, setCommittedUrl] = useState(url);
  const [browserMode, setBrowserMode] = useState<'iframe' | 'snapshot'>('iframe');
  const [viewport, setViewport] = useState<BrowserViewport>(() => cfg.viewport ?? 'desktop');
  const [liveOpened, setLiveOpened] = useState(() => browserMode === 'iframe');
  const [snapshotOpened, setSnapshotOpened] = useState(() => browserMode === 'snapshot');
  const [deferredLiveUrl, setDeferredLiveUrl] = useState<string | null>(null);
  const [iframeKey, setIframeKey] = useState(1);
  const [method, setMethod] = useState<NonNullable<ToolNodeConfig['method']>>(() => cfg.method ?? 'GET');
  const [headersJson, setHeadersJson] = useState(() => cfg.headers ? JSON.stringify(cfg.headers, null, 2) : '{}');
  const [reqBody, setReqBody] = useState(() => cfg.body ?? '');
  const [dbPath, setDbPath] = useState(() => cfg.dbPath ?? '');
  const [sql, setSql] = useState(() => cfg.sql ?? "SELECT name FROM sqlite_master WHERE type='table';");
  const databaseDraft = useRef({ path: dbPath, sql });
  const updateDatabasePath = (path: string) => {
    databaseDraft.current = { ...databaseDraft.current, path };
    setDbPath(path);
  };
  const updateDatabaseQuery = (query: string) => {
    databaseDraft.current = { ...databaseDraft.current, sql: query };
    setSql(query);
  };
  const databaseRepoPath = useGraphStore(s => s.graph?.repoPath ?? '');
  const databaseFingerprints = useDatabaseFingerprints(dbPath, sql, databaseRepoPath, node.meta?.worktreePath, node.meta?.forkRootId, cfg.toolKind === 'database');
  const [databaseUnconfirmed, setDatabaseUnconfirmed] = useState<{ snapshotId: string | undefined }>();
  const [previewFormat, setPreviewFormat] = useState<'html' | 'svg' | 'mermaid'>(() => cfg.previewFormat ?? 'html');
  const [previewCode, setPreviewCode] = useState(() => cfg.previewCode ??
    '<!doctype html><html><body style="font-family:sans-serif;padding:24px;"><h2>Live Preview</h2></body></html>');
  // One persistence/run transaction per real target, including across a
  // close/reopen. Opening authority is separate from the transport lease.
  const runLeaseKey = workbenchLeaseKey(opening, 'run');
  const running = useWorkbenchBusy(runLeaseKey);
  const [runFeedback, setRunFeedback] = useState<WorkbenchFeedback>();
  const canvasRun = useCanvasNodeAction(cfg.toolKind === 'http_client' ? node.id : undefined, 'run', isZh);
  const httpPending = running || canvasRun.pending || (cfg.toolKind === 'http_client' && snap?.status === 'running');
  const activeRunFeedback = runFeedback?.sessionId === (cfg.toolKind === 'terminal' ? snap?.sessionId : undefined) &&
    (cfg.toolKind !== 'http_client' || runFeedback?.httpSnapshot === httpSnapshotIdentity(snap))
    ? runFeedback : undefined;
  const queryConfirmation = useFixedEditorConfirmation<HTMLTextAreaElement>(cfg.toolKind === 'database' && !running);
  const previewCodeId = useId();
  const runtimeSessionId = cfg.toolKind === 'terminal' ? snap?.sessionId : undefined;
  const ownsRuntime = () => sameWorkbenchRuntime(opening, liveNode(), runtimeSessionId);
  const observationOwner = { ...opening.visit, nodeId: opening.nodeId };
  const databaseState = databaseObservationState(snap, observationOwner, databaseFingerprints.target, databaseFingerprints.query);
  const databasePreviousUnconfirmed = !!databaseUnconfirmed && databaseState.observation?.id === databaseUnconfirmed.snapshotId;
  const canPreviewDatabaseTable = databaseState.canPreviewTable && !databasePreviousUnconfirmed && !running;
  const capture = cfg.toolKind === 'browser' ? capturedBrowserFix(snap, observationOwner) : undefined;
  const browserObservation = cfg.toolKind === 'browser' ? ownedBrowserObservation(snap, observationOwner) : undefined;
  const fixOwnerId = cfg.toolKind === 'browser' ? capture?.observation.id : runtimeSessionId;
  const ownsFix = () => ownsRuntime() && (cfg.toolKind !== 'browser' || (!!capture &&
    capturedBrowserFix(liveNode()?.toolSnapshot, observationOwner)?.observation.id === capture.observation.id));
  const fixLeaseKey = workbenchLeaseKey(opening, 'fix', fixOwnerId);
  const fixPending = useWorkbenchBusy(fixLeaseKey);
  const terminalSession = runningTerminalSession(node);
  const targetName = useCanvasNodeActionTarget(node, isZh);
  const [fixFeedback, setFixFeedback] = useState<WorkbenchFeedback>();
  const [stopFeedback, setStopFeedback] = useState<WorkbenchFeedback>();
  const [portFeedback, setPortFeedback] = useState<Record<number, WorkbenchFeedback>>({});
  const stop = useCanvasNodeAction(node.id, 'stop', isZh, ownsRuntime, (message, { kind }) => {
    setStopFeedback({ sessionId: runtimeSessionId, kind, message });
  });
  const label = (en: string, zh: string) => namedCanvasAction(isZh ? zh : en, targetName, isZh);
  const reportFixFailure = () => setFixFeedback({
    sessionId: fixOwnerId, kind: 'error', message: label('Could not create a fix node', '无法创建修复节点'),
  });
  const renderRuntimeFeedback = () => ([fixFeedback, stopFeedback, ...Object.values(portFeedback)]).map((feedback, index) => {
    if (!feedback || feedback.sessionId !== (index === 0 ? fixOwnerId : runtimeSessionId)) return null;
    const isError = feedback.kind === 'error';
    return <p key={index} role={isError ? 'alert' : 'status'}
      className={`shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-1.5 text-ui-11px ${isError ? 'text-rose-500' : 'text-[var(--text-muted)]'}`}>
      {feedback.message}
    </p>;
  });

  const persistAndRun = async (patch: Partial<ToolNodeConfig>) => {
    const target = liveNode();
    if (!target?.toolConfig || !sameWorkbenchRuntime(opening, target, runtimeSessionId)) return;
    if (opening.toolKind === 'http_client' && httpPending) return;
    const release = workbenchLeases.begin(runLeaseKey);
    if (!release) return;
    setRunFeedback(undefined);
    const submitted = { ...target.toolConfig, ...patch, toolKind: target.toolConfig.toolKind };
    let httpOwner: HttpReceiptOwner | undefined = opening.toolKind === 'http_client' ? httpReceiptOwner(target, submitted) : undefined;
    const reportFailure = () => {
      const current = liveNode();
      if (ownsRuntime() && (!httpOwner || (current && ownsHttpReceipt(current, httpOwner)))) setRunFeedback({
        sessionId: runtimeSessionId, kind: 'error', message: label('Execution failed', '执行失败'),
        ...(opening.toolKind === 'http_client' ? { httpSnapshot: httpSnapshotIdentity(liveNode()?.toolSnapshot) } : {}),
      });
    };
    try {
      const acknowledgement = await apiClient.updateNode(activeTaskId, target.id, { toolConfig: submitted });
      // Persisting the configuration cannot authorize a later run after
      // closing/reopening or changing the target/process while it was pending.
      if (!ownsRuntime()) return;
      if (acknowledgement?.node?.id !== target.id || acknowledgement.node.toolConfig?.toolKind !== opening.toolKind) {
        reportFailure();
        return;
      }
      if (opening.toolKind === 'http_client') {
        // A configuration acknowledgement, even a successful one, must not
        // authorize a different HTTP request than the submitted draft.
        if (httpRequestIdentity(acknowledgement.node.toolConfig) !== httpRequestIdentity(submitted)) {
          reportFailure();
          return;
        }
        const beforeRun = liveNode();
        if (!beforeRun || !ownsRuntime()) return;
        const beforeConfig = httpRequestIdentity(beforeRun.toolConfig);
        if (beforeConfig !== httpRequestIdentity(target.toolConfig) && beforeConfig !== httpRequestIdentity(submitted)) return;
        const owner = httpReceiptOwner(beforeRun, submitted);
        httpOwner = owner;
        const reply = await apiClient.runToolNode(activeTaskId, target.id, patch);
        if (!ownsRuntime()) return;
        const snapshot = httpTerminalReceipt(reply?.snapshot);
        if (!snapshot) {
          reportFailure();
          return;
        }
        // A real HTTP receipt can arrive before its graph.patched event.
        // Reuse the task/graph/node reconciliation boundary; do not override
        // a newer websocket result or a newly edited persisted request.
        useGraphStore.getState().reconcileCanvasNodeAcknowledgement(opening.visit, target.id, current =>
          ownsHttpReceipt(current, owner) ? {
            ...current, toolSnapshot: snapshot,
            status: snapshot.status === 'error' ? 'failed' : 'completed',
          } : null);
      } else {
        await apiClient.runToolNode(activeTaskId, target.id, patch);
      }
    } catch {
      reportFailure();
    } finally {
      release();
    }
  };

  // SQLite execution is based on the submitted editor revision. A table
  // shortcut additionally requires the exact observation that supplied its
  // identifier, rather than borrowing a mutable path from the editor.
  const runDatabase = async (table?: string, observationId?: string) => {
    const target = liveNode();
    if (!target?.toolConfig || target.toolConfig.toolKind !== 'database') return;
    if (table !== undefined) {
      if (!canPreviewDatabaseTable || !observationId ||
          ownedDatabaseObservation(target.toolSnapshot, observationOwner)?.id !== observationId ||
          target.toolSnapshot?.status !== 'ok' || !target.toolSnapshot.tables?.some(t => t.name === table) ||
          databaseDraft.current.path !== dbPath) return;
    }
    const release = workbenchLeases.begin(runLeaseKey);
    if (!release) return;
    if (table !== undefined) updateDatabaseQuery(tablePreviewQuery(table));
    const submitted = databaseDraft.current;
    const before = ownedDatabaseObservation(target.toolSnapshot, observationOwner)?.id;
    const initial = target.toolConfig;
    const priorConfig = { dbPath: initial.dbPath, sql: initial.sql };
    const workspace = { repo: useGraphStore.getState().graph?.repoPath ?? '', worktree: target.meta?.worktreePath, fork: target.meta?.forkRootId };
    const patch = { dbPath: submitted.path, sql: submitted.sql };
    setRunFeedback(undefined);
    setDatabaseUnconfirmed({ snapshotId: before });
    const current = () => {
      const n = liveNode(), graph = useGraphStore.getState().graph;
      return n && graph?.repoPath === workspace.repo && n.meta?.worktreePath === workspace.worktree &&
        n.meta?.forkRootId === workspace.fork && databaseDraft.current === submitted ? n : undefined;
    };
    const report = (changed = false) => {
      if (ownsRuntime()) setRunFeedback({ sessionId: undefined, kind: 'error',
        message: changed ? label('SQL or database changed; run again', 'SQL 或数据库已更改，请重新执行')
          : label('Execution failed', '执行失败') });
    };
    const sameConfig = (config: ToolNodeConfig | undefined, values: { dbPath?: string; sql?: string }) =>
      config?.toolKind === 'database' && config.dbPath === values.dbPath && config.sql === values.sql;
    try {
      const [targetHash, queryHash] = await Promise.all([
        databaseTargetFingerprint(submitted.path, workspace.repo, workspace.worktree, workspace.fork),
        databaseQueryFingerprint(submitted.sql),
      ]);
      const expectedDatabase: DatabaseExecutionExpectation = {
        graphId: opening.visit.graphId, graphCreatedAt: opening.visit.graphCreatedAt, target: targetHash,
        ...(observationId ? { observationId } : {}),
      };
      const live = current();
      if (!live || !sameConfig(live.toolConfig, priorConfig) ||
          (observationId && (ownedDatabaseObservation(live.toolSnapshot, observationOwner)?.target !== targetHash ||
            ownedDatabaseObservation(live.toolSnapshot, observationOwner)?.id !== observationId || live.toolSnapshot?.status !== 'ok'))) {
        report(true); return;
      }
      const ack = await apiClient.updateNode(activeTaskId, target.id, {
        toolConfig: { ...target.toolConfig, ...patch }, expectedDatabase,
      });
      const after = current();
      if (!after) { report(true); return; }
      if (ack?.node?.id !== target.id || !sameConfig(ack.node.toolConfig, patch) ||
          (!sameConfig(after.toolConfig, priorConfig) && !sameConfig(after.toolConfig, patch)) ||
          (observationId && ownedDatabaseObservation(after.toolSnapshot, observationOwner)?.id !== observationId)) {
        report(); return;
      }
      const response = await apiClient.runToolNode(activeTaskId, target.id, { ...patch, expectedDatabase });
      if (!ownsRuntime()) return;
      const observed = ownedDatabaseObservation(response?.snapshot, observationOwner);
      if (!observed || observed.id === before || observed.target !== targetHash || observed.query !== queryHash ||
          response.snapshot.status !== 'ok') { report(); return; }
      // A confirmed receipt is not allowed to overwrite a newer WS capture.
      // Refresh through the store's authoritative detail reconciliation only
      // when the live graph hasn't received the result yet.
      if (ownedDatabaseObservation(liveNode()?.toolSnapshot, observationOwner)?.id === before) {
        await useGraphStore.getState().syncActiveTaskSilently();
        if (ownsRuntime() && ownedDatabaseObservation(liveNode()?.toolSnapshot, observationOwner)?.id === before) report();
      }
    } catch {
      report();
    } finally {
      release();
    }
  };

  const handleSendFixNode = async (errorContext: string) => {
    const target = liveNode();
    if (!target || !ownsFix()) return;
    const release = workbenchLeases.begin(fixLeaseKey);
    if (!release) return;
    const title = isZh ? `修复 · ${target.title}` : `Fix · ${target.title}`;
    setFixFeedback(undefined);
    try {
      const response = await apiClient.appendNode(activeTaskId, target.id, {
        title, prompt: errorContext, type: 'fix', edgeKind: capture ? 'derives' : 'feedback',
        ...(capture ? { expectedBrowserObservationId: capture.observation.id } : {}),
        payloadMode: 'error', placementHint: 'flow', autoRun: true,
      });
      if (!ownsFix()) return;
      if (!confirmedFixNode(response, target.id, title, errorContext)) {
        reportFixFailure();
        return;
      }
      close();
      notify(label('Created fix node', '已创建修复节点'), { kind: 'success', announce: true });
    } catch {
      if (ownsFix()) reportFixFailure();
    } finally {
      release();
    }
  };

  const appendPortBrowser = async (port: number) => {
    const target = liveNode();
    if (!target || !ownsRuntime() || !Number.isInteger(port) || port < 1 || port > 65535 || !target.toolSnapshot?.ports?.includes(port)) return;
    const release = workbenchLeases.begin(workbenchLeaseKey(opening, 'port', runtimeSessionId, port));
    if (!release) return;
    setPortFeedback(previous => { const next = { ...previous }; delete next[port]; return next; });
    const publish = (accepted: boolean) => {
      if (!ownsRuntime() || !liveNode()?.toolSnapshot?.ports?.includes(port)) return;
      setPortFeedback(previous => ({ ...previous, [port]: {
        sessionId: runtimeSessionId, kind: accepted ? 'success' : 'error',
        message: accepted ? (isZh ? `已创建 localhost:${port} 浏览器节点` : `Created browser node for localhost:${port}`)
          : (isZh ? `无法创建浏览器节点：localhost:${port}` : `Could not create browser node: localhost:${port}`),
      } }));
    };
    try { publish(confirmedPortBrowser((await apiClient.appendNode(activeTaskId, target.id, portBrowserRequest(port)))?.node, target.id, port)); }
    catch { publish(false); } finally { release(); }
  };

  const renderSendFix = (context: string | undefined, compact = false) => {
    const text = isZh ? '发给修复节点' : 'Send to Fix';
    return <ActionButton label={text} tooltip={false} variant="secondary" size={compact ? 'xs' : 'sm'}
      disabled={!context} aria-busy={fixPending || undefined} aria-disabled={fixPending || !context || undefined}
      className={compact ? 'mt-2 w-full aria-disabled:opacity-50' : 'aria-disabled:opacity-50'}
      onClick={() => { if (context) void handleSendFixNode(context); }}>
      <Wrench aria-hidden="true" className={compact ? 'h-3 w-3' : 'h-3.5 w-3.5'} />
      <span>{text}</span>
    </ActionButton>;
  };

  const renderTerminal = () => (
    <div className="flex h-[560px] max-h-[78vh] flex-col">
      <div className="flex flex-wrap items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? '终端命令' : 'Terminal command'} className="flex-1 basis-[220px]" control={
          <Input
            mono
            value={command}
            onChange={(e) => setCommand(e.target.value)}
            onCommit={(event) => void persistAndRun({ command: event.currentTarget.value })}
            placeholder={isZh ? '输入命令（例如 pnpm dev 或 pnpm test）' : 'Command (e.g. pnpm dev)'}
          />
        } />
        <ActionButton label={snap?.status === 'running' ? (isZh ? '重启' : 'Restart') : isZh ? '运行' : 'Run'} icon={<Play className="h-3.5 w-3.5" />} variant="primary" size="sm" disabled={running} onClick={() => void persistAndRun({ command })} />
        {snap?.status === 'running' && (
          <ActionButton label={isZh ? '停止' : 'Stop'} tooltip={false} variant="danger" size="sm"
            aria-busy={stop.pending || undefined} aria-disabled={stop.pending || undefined}
            className="aria-disabled:opacity-50"
            onClick={() => {
              const current = liveNode();
              if (current?.toolSnapshot?.status === 'running' && current.toolSnapshot.sessionId === snap.sessionId) {
                if (!stop.pending) setStopFeedback(undefined);
                stop.run(targetName);
              }
            }}>
            <Square aria-hidden="true" className="h-3 w-3 fill-current" />
            <span>{isZh ? '停止' : 'Stop'}</span>
          </ActionButton>
        )}
        {renderSendFix(`根据终端「${node.title}」的最新日志定位报错并修复。`)}
      </div>

      {snap?.ports && snap.ports.length > 0 && (
        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-input)] px-4 py-1.5 text-ui-11px text-[var(--text-muted)]">
          <span>{isZh ? '检测到监听端口：' : 'Detected ports:'}</span>
          {snap.ports.map((p) => (
            <WorkbenchPortButton key={p} opening={opening} sessionId={runtimeSessionId} port={p} isZh={isZh} onActivate={() => void appendPortBrowser(p)} />
          ))}
        </div>
      )}

      <div className="flex min-h-0 flex-1 flex-col bg-[#0c0e12]">
        {renderRuntimeFeedback()}
        <ScrollableReadingRegion label={isZh ? '终端输出' : 'Terminal output'} className="min-h-0 flex-1"
          followEnd resetKey={runtimeSessionId}>
          <pre className="p-4 font-mono text-ui-11-5px leading-[1.6] text-slate-200">
            {snap?.logTail?.join('\n') || (isZh ? '点击上方「运行」启动实时终端…' : 'Click Run to start live terminal…')}
          </pre>
        </ScrollableReadingRegion>
      </div>

      <TerminalInput opening={opening} title={targetName}
        sessionId={snap?.sessionId} running={Boolean(terminalSession)} />
    </div>
  );

  const renderBrowser = () => {
    const preset = BROWSER_VIEWPORT_PRESETS[viewport];
    const viewportName = (value: BrowserViewport) => isZh
      ? ({ desktop: '桌面', tablet: '平板', mobile: '手机' } as const)[value]
      : ({ desktop: 'Desktop', tablet: 'Tablet', mobile: 'Mobile' } as const)[value];
    const dimensions = (value: BrowserViewport) => {
      const size = BROWSER_VIEWPORT_PRESETS[value];
      return `${viewportName(value)} · ${size.width} × ${size.height}`;
    };
    const captureCaption = browserObservation
      ? (isZh ? '捕获视口：' : 'Captured viewport: ') + dimensions(browserObservation.viewport) + (isZh ? '（预设）' : ' (preset)')
      : (isZh ? '捕获视口未确认' : 'Capture viewport unconfirmed');
    const changeBrowserMode = (next: 'iframe' | 'snapshot') => {
      if (next === 'iframe') {
        setLiveOpened(true);
        if (deferredLiveUrl !== null && deferredLiveUrl !== committedUrl) {
          setCommittedUrl(deferredLiveUrl);
          setIframeKey(key => key + 1);
        }
        setDeferredLiveUrl(null);
      } else setSnapshotOpened(true);
      setBrowserMode(next);
    };
    const commitBrowserUrl = (draft = url) => {
      if (workbenchLeases.busy(runLeaseKey)) return;
      const trimmed = draft.trim();
      if (!/^https?:\/\//i.test(trimmed)) {
        notify(
          isZh ? '请输入以 http:// 或 https:// 开头的完整地址' : 'URL must start with http:// or https://',
          { kind: 'error' },
        );
        return;
      }
      if (browserMode === 'iframe') {
        setCommittedUrl(trimmed);
        setIframeKey((k) => k + 1);
        setDeferredLiveUrl(null);
      } else {
        // Snapshot probing is not permission to navigate a hidden live frame.
        // Defer a new requested address until the user explicitly opens Live.
        setDeferredLiveUrl(trimmed === committedUrl ? null : trimmed);
      }
      void persistAndRun({ url: trimmed, viewport });
    };
    const safeIframeSrc = /^https?:\/\//i.test(committedUrl.trim()) ? committedUrl.trim() : 'about:blank';
    return (
      <div className="flex h-[620px] max-h-[80vh] flex-col">
        <div className="flex flex-wrap items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
          <FieldRow layout="stacked" label={isZh ? '浏览器地址' : 'Browser address'} className="flex-1 basis-[240px]" control={
            <Input
              mono
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              onCommit={(event) => commitBrowserUrl(event.currentTarget.value)}
              placeholder={localToolExample()}
            />
          } />

          <div className="flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] p-0.5">
            {(
              [
                ['desktop', Monitor, isZh ? '桌面视口' : 'Desktop viewport'],
                ['tablet', Tablet, isZh ? '平板视口' : 'Tablet viewport'],
                ['mobile', Smartphone, isZh ? '手机视口' : 'Mobile viewport'],
              ] as const
            ).map(([vp, Icon, label]) => (
              <IconButton
                key={vp}
                size="sm"
                label={label}
                icon={<Icon className="h-3.5 w-3.5" />}
                aria-pressed={viewport === vp}
                tooltipDetail={dimensions(vp) + ' CSS px'}
                onClick={() => setViewport(vp)}
              />
            ))}
          </div>

          <SegmentedControl value={browserMode} onChange={changeBrowserMode} appearance="compact"
            ariaLabel={isZh ? '浏览器显示模式' : 'Browser display mode'}
            options={[
              { value: 'iframe', label: isZh ? '实时交互' : 'Live' },
              { value: 'snapshot', label: isZh ? '真实截图' : 'Snapshot' },
            ]} />

          <ActionButton label={isZh ? '刷新探测' : 'Reload'} icon={<RefreshCw className={`h-3.5 w-3.5 ${running ? 'animate-spin' : ''}`} />}
            variant="secondary"
            size="sm"
            disabled={running}
            onClick={() => commitBrowserUrl()} />
        </div>

        {renderRuntimeFeedback()}
        <div className="flex min-h-0 flex-1 flex-col overflow-hidden md:flex-row">
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {(liveOpened || browserMode === 'iframe') && (
              <BrowserPreviewPane active={browserMode === 'iframe'}
                label={isZh ? '实时浏览器预览' : 'Live browser preview'}
                caption={(isZh ? '布局视口：' : 'CSS viewport: ') + dimensions(viewport) + ' CSS px'}
                resetKey={iframeKey}>
                <iframe
                  key={iframeKey}
                  src={safeIframeSrc}
                  title={node.title}
                  tabIndex={browserMode === 'iframe' ? 0 : -1}
                  width={preset.width}
                  height={preset.height}
                  style={{ width: preset.width, height: preset.height, border: 0, boxSizing: 'content-box' }}
                  className="block shrink-0 rounded-lg bg-white shadow-sm"
                />
              </BrowserPreviewPane>
            )}
            {(snapshotOpened || browserMode === 'snapshot') && <BrowserPreviewPane active={browserMode === 'snapshot'}
              label={isZh ? '浏览器截图预览' : 'Browser snapshot preview'}
              caption={captureCaption} resetKey={snap?.screenshotUrl}>
              {snap?.screenshotUrl ? (
                <AssetImage src={snap.screenshotUrl} alt={snap.pageTitle || node.title}
                  className="block h-auto max-w-none shrink-0 rounded-lg bg-white shadow-sm" />
              ) : (
                <div className="w-[240px] min-h-[160px] max-w-full rounded-xl border border-dashed border-[var(--border-default)] bg-[var(--bg-panel)] p-4 text-center text-ui-12px text-[var(--text-muted)]">
                  {isZh
                    ? '点击上方「刷新探测」由无头浏览器捕获真实页面截图与控制台诊断'
                    : 'Click Reload to capture a real headless browser screenshot & diagnostics'}
                </div>
              )}
            </BrowserPreviewPane>}
          </div>

          <ScrollableReadingRegion label={isZh ? '页面状态与诊断' : 'Page Diagnostics'}
            className="max-h-[45%] min-h-0 shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-panel)] md:w-[250px] md:max-h-none md:border-l md:border-t-0">
            <div className="p-3 text-ui-11-5px [overflow-wrap:anywhere]">
            <div className="mb-2 font-semibold text-[var(--text-primary)]">
              {isZh ? '页面状态与诊断' : 'Page Diagnostics'}
            </div>
            <div className="space-y-1.5 font-mono text-ui-10-5px text-[var(--text-secondary)]">
              <div>Title: {snap?.pageTitle || '—'}</div>
              <div>HTTP: {snap?.httpStatus ?? '—'} {snap?.latencyMs != null ? `(${snap.latencyMs}ms)` : ''}</div>
              <div>{captureCaption}</div>
            </div>
            {(snap?.consoleErrors?.length || snap?.networkErrors?.length || (snap?.httpStatus ?? 0) >= 400) ? (
              <div className="mt-3 space-y-1.5">
                <div className="flex items-center gap-1 text-ui-11px font-medium text-rose-500">
                  <AlertCircle className="h-3.5 w-3.5" />
                  <span>{isZh ? '异常记录' : 'Errors'}</span>
                </div>
                <div className="space-y-1 font-mono text-ui-10px text-rose-500">
                  {[...(snap?.consoleErrors ?? []), ...(snap?.networkErrors ?? [])].map((e, i) => (
                    <div key={i} className="rounded bg-rose-500/10 p-1.5">{e}</div>
                  ))}
                </div>
                <p className="break-words text-[var(--text-secondary)]">
                  {capture ? (capture.observation.documentOrigin
                    ? (isZh ? '捕获页面来源：' : 'Captured page origin: ') + capture.observation.documentOrigin
                    : (isZh ? '探测请求来源：' : 'Probe request origin: ') + capture.observation.requestedOrigin)
                    : (isZh ? '此记录的来源未确认。请刷新探测后再发送。' : 'Capture source unconfirmed. Reload to capture before sending.')}
                </p>
                {renderSendFix(capture?.prompt, true)}
              </div>
            ) : (
              <p className="mt-3 text-ui-11px text-[var(--text-muted)]">
                {isZh
                  ? '提示：外部站点若禁止 iframe 嵌入，可优先用于本地开发服务（localhost）实时交互预览。'
                  : 'Note: best suited for local dev servers (localhost) and embeddable web pages.'}
              </p>
            )}
            </div>
          </ScrollableReadingRegion>
        </div>
      </div>
    );
  };

  const renderHttpClient = () => {
    const recorded = httpResponseResult(snap);
    const hasRecord = httpResultHasRecord(recorded);
    const result: HttpResponseResult = !hasRecord && httpPending ? { kind: 'running' }
      : !hasRecord && activeRunFeedback ? { kind: 'failed' } : recorded;
    const stateText = result.kind === 'idle'
      ? (isZh ? '尚未发送请求。点击「发送请求」查看响应。' : 'No request sent yet. Click Send to inspect response…')
      : httpResponseStateText(result, isZh);
    const metaText = httpResponseMetaText(result);
    const responseText = result.kind === 'body' ? result.body
      : result.kind === 'unconfirmed' && result.preview !== undefined ? stateText + '\n\n' + result.preview
      : result.kind === 'failed' && result.detail ? stateText + '\n' + result.detail
      : stateText;
    return (
    <div className="flex h-[560px] max-h-[78vh] flex-col">
      <div className="flex items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? 'HTTP 方法' : 'HTTP method'} control={
          <Select
            size="sm"
            value={method}
            onChange={(v) => setMethod(v as NonNullable<ToolNodeConfig['method']>)}
            options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD'].map((m) => ({ value: m, label: m }))}
            className="w-28"
          />
        } />
        <FieldRow layout="stacked" label={isZh ? '请求地址' : 'Request URL'} className="flex-1" control={
          <Input mono value={url} onChange={(e) => setUrl(e.target.value)} placeholder={localToolExample()} />
        } />
        <ActionButton label={httpPending ? (isZh ? '请求中…' : 'Sending…') : isZh ? '发送请求' : 'Send'} icon={<Send className="h-3.5 w-3.5" />}
          variant="primary"
          size="sm"
          disabled={httpPending} aria-busy={httpPending || undefined}
          onClick={() => {
            let parsedHeaders: Record<string, string> | undefined;
            try {
              const raw = JSON.parse(headersJson) as unknown;
              if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
                throw new Error('Must be JSON object');
              }
              parsedHeaders = Object.fromEntries(
                Object.entries(raw as Record<string, unknown>).map(([k, v]) => [k, String(v)]),
              );
            } catch {
              notify(
                isZh ? 'Headers 必须是合法 JSON 对象' : 'Headers must be a valid JSON object',
                { kind: 'error' },
              );
              return;
            }
            void persistAndRun({ method, url, headers: parsedHeaders, body: reqBody });
          }} />
      </div>

      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-subtle)] md:grid-cols-2 md:divide-x md:divide-y-0">
        <div className="space-y-3 overflow-y-auto p-4">
          <FieldRow layout="stacked" label={isZh ? '请求头（JSON）' : 'Headers (JSON)'} control={
            <Textarea mono rows={4} value={headersJson} onChange={(e) => setHeadersJson(e.target.value)} />
          } />
          {method !== 'GET' && method !== 'HEAD' && (
            <FieldRow layout="stacked" label={isZh ? '请求正文' : 'Request body'} control={
              <Textarea mono rows={8} value={reqBody} onChange={(e) => setReqBody(e.target.value)} />
            } />
          )}
        </div>

        <div className="flex min-h-0 flex-col overflow-hidden p-4">
          <div className="mb-2 flex flex-wrap items-center justify-between gap-1 font-mono text-ui-11px">
            <span className="font-medium text-[var(--text-primary)]">
              {hasRecord ? (result.kind === 'failed' ? (isZh ? '上次请求结果' : 'Last request result') :
                (isZh ? '上次记录的响应' : 'Last recorded response')) : (isZh ? '响应' : 'Response')}
            </span>
            {metaText && <span className={result.kind === 'failed' ? 'text-rose-500' :
              result.kind === 'body' || result.kind === 'empty' ? 'text-emerald-500' : 'text-[var(--text-muted)]'}>
              {metaText}
            </span>}
          </div>
          {hasRecord && httpPending && <p role="status" className="mb-2 text-ui-11px text-[var(--text-muted)]">
            {isZh ? '请求处理中… 暂显示上次记录。' : 'Request in progress… Showing the previous record.'}
          </p>}
          <ScrollableReadingRegion label={isZh ? 'HTTP 响应' : 'HTTP response'}
            resetKey={snap?.updatedAt}
            className="min-h-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]">
            <pre role={result.kind === 'failed' && !activeRunFeedback ? 'alert' :
              result.kind === 'running' || result.kind === 'empty' ? 'status' : undefined}
              className="p-3 font-mono text-ui-11px leading-relaxed text-[var(--text-secondary)]">
              {responseText}
            </pre>
          </ScrollableReadingRegion>
        </div>
      </div>
    </div>
    );
  };

  const renderDatabase = () => (
    <div className="flex h-[580px] max-h-[80vh] flex-col">
      <div className="flex items-end gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? 'SQLite 文件' : 'SQLite file'} className="flex-1" control={
          <Input
            mono
            value={dbPath}
            onChange={(e) => updateDatabasePath(e.target.value)}
            placeholder={isZh ? 'SQLite 文件路径（留空默认打开当前工作台库）' : 'SQLite path (empty = workspace db)'}
          />
        } />
        <ActionButton
          variant="primary"
          size="sm"
          label={runSqlLabel}
          fixedShortcut={queryConfirmation.shortcut} hintPlacement="below-end" className="relative"
          disabled={running}
          onClick={() => void runDatabase()}
        >
          <Play aria-hidden="true" className="h-3.5 w-3.5" />
          <span>{runSqlLabel}</span>
        </ActionButton>
      </div>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside className="w-[min(210px,30%)] shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sidebar)] p-3">
          <div className="mb-2 text-ui-11px font-semibold text-[var(--text-muted)]">
            {databaseState.canPreviewTable && !databasePreviousUnconfirmed
              ? (isZh ? `数据表 (${snap?.tables?.length ?? 0})` : `Tables (${snap?.tables?.length ?? 0})`)
              : (isZh ? '数据表' : 'Tables')}
          </div>
          {!canPreviewDatabaseTable && <p role="status" className="mb-2 break-words text-ui-11px text-[var(--text-muted)]">
            {running ? (isZh ? '正在确认数据库…' : 'Confirming database…')
              : !databaseState.observation || databasePreviousUnconfirmed || !databaseState.sameTarget
                ? (isZh ? '运行 SQL 以确认当前数据库的表' : 'Run SQL to confirm tables for this database')
                : snap?.status === 'error' ? (isZh ? '查询失败，表未确认' : 'Query failed; tables unconfirmed')
                : (isZh ? '尚未确认表结构' : 'Schema not yet confirmed')}
          </p>}
          <div className="space-y-1">
            {(snap?.tables ?? []).map((tb) => (
              <ActionButton key={tb.name} label={tb.name} variant="plain" size="auto" tooltip={false} disabled={!canPreviewDatabaseTable} aria-busy={running || undefined}
                onClick={() => void runDatabase(tb.name, databaseState.observation?.id)}
                className="flex w-full cursor-pointer flex-col rounded-lg px-2 py-1.5 text-left transition hover:bg-[var(--bg-hover)] disabled:cursor-not-allowed disabled:opacity-50"
              >
                <span className="truncate font-mono text-ui-11-5px font-medium text-[var(--text-primary)]">
                  {tb.name}
                </span>
                <span className="truncate font-mono text-ui-9-5px text-[var(--text-muted)]">
                  {tb.columns.slice(0, 4).join(', ')}
                </span>
              </ActionButton>
            ))}
          </div>
        </aside>

        <div className="flex min-w-0 flex-1 flex-col overflow-hidden p-4">
          <FieldRow layout="stacked" label={isZh ? 'SQL 查询' : 'SQL query'} control={
            <Textarea
              mono
              rows={4}
              value={sql}
              onChange={(e) => updateDatabaseQuery(e.target.value)}
              {...queryConfirmation.bind(() => void runDatabase())}
            />
          } />

          {(snap?.columns || snap?.tables || snap?.error) && (!databaseState.sameQuery || running || databasePreviousUnconfirmed) &&
            <p role="status" className="mt-2 break-words text-ui-11px text-[var(--text-muted)]">
              {running ? (isZh ? '正在运行；以下为先前结果' : 'Running; previous results below')
                : !databaseState.observation ? (isZh ? '以下为未确认来源的先前结果' : 'Previous results with unverified source')
                : (isZh ? '以下为先前结果，并非当前数据库或查询的已确认结果' : 'Previous results, not confirmed for the current database or query')}
            </p>}
          <ScrollableReadingRegion label={isZh ? '数据库查询结果' : 'Database query results'}
            className="mt-3 min-h-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-input)]">
            {snap?.error ? (
              <div className="p-4 font-mono text-ui-11-5px text-rose-500">{snap.error}</div>
            ) : snap?.columns && snap.rows ? (
              <table className="w-full text-left font-mono text-ui-11px">
                {snap.rowsTruncated && (
                  <caption className="px-3 py-2 text-left text-[var(--text-muted)]">
                    {snap.rows.length === 0
                      ? (isZh ? '单行超出预览上限，未计算总行数' : 'Row exceeds preview limit; total not counted')
                      : (isZh ? `仅预览前 ${snap.rows.length} 行，未计算总行数` : `Showing the first ${snap.rows.length} rows; total not counted`)}
                  </caption>
                )}
                <thead className="sticky top-0 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]">
                  <tr>
                    {snap.columns.map((c) => (
                      <th key={c} className="px-3 py-1.5 font-medium">{c}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--border-subtle)] text-[var(--text-secondary)]">
                  {snap.rows.map((row, rIdx) => (
                    <tr key={rIdx} className="hover:bg-[var(--bg-hover)]">
                      {row.map((val, cIdx) => (
                        <td key={cIdx} className="max-w-[260px] truncate px-3 py-1.5">
                          {val === null || val === undefined ? 'NULL' : String(val)}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="py-12 text-center text-ui-12px text-[var(--text-muted)]">
                {databaseState.sameQuery && snap?.status === 'ok' && snap.tables
                  ? (isZh ? '已确认表结构，暂无查询行' : 'Schema confirmed; no query rows')
                  : (isZh ? '点击「执行 SQL」或左侧表名查看结果' : 'Run SQL or click a table on the left')}
              </div>
            )}
          </ScrollableReadingRegion>
        </div>
      </div>
    </div>
  );

  const renderLivePreview = () => (
    <div className="flex h-[580px] max-h-[80vh] flex-col">
      <div className="flex items-end justify-between gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-2.5">
        <FieldRow layout="stacked" label={isZh ? '预览格式' : 'Preview format'} control={
          <Select
            size="sm"
            value={previewFormat}
            onChange={(v) => setPreviewFormat(v as 'html' | 'svg' | 'mermaid')}
            options={[
              { value: 'html', label: 'HTML / CSS / JS' },
              { value: 'svg', label: 'SVG Vector' },
            ]}
            className="w-44"
          />
        } />
        <Button variant="primary" size="sm" disabled={running} onClick={() => void persistAndRun({ previewFormat, previewCode })}>
          <span>{isZh ? '保存并同步到画布' : 'Save to node'}</span>
        </Button>
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 divide-y divide-[var(--border-subtle)] md:grid-cols-2 md:divide-x md:divide-y-0">
        <div className="flex min-h-0 flex-col bg-[var(--bg-input)]">
          <label htmlFor={previewCodeId} className="px-4 pt-2.5 text-ui-11px font-medium text-[var(--text-secondary)]">
            {isZh ? '预览代码' : 'Preview code'}
          </label>
          <textarea
            id={previewCodeId}
            value={previewCode}
            onChange={(e) => setPreviewCode(e.target.value)}
            className="min-h-0 w-full flex-1 resize-none bg-[var(--bg-input)] p-4 font-mono text-ui-11-5px leading-relaxed text-[var(--text-primary)] outline-none"
          />
        </div>
        <iframe
          sandbox="allow-scripts"
          srcDoc={previewFormat === 'svg' ? `<!doctype html><html><body style="margin:0;display:flex;align-items:center;justify-content:center;min-height:100vh;">${previewCode}</body></html>` : previewCode}
          title={node.title}
          className="h-full w-full bg-white"
        />
      </div>
    </div>
  );

  const headerIcon =
    cfg.toolKind === 'terminal' ? (
      <Terminal className="h-4 w-4 text-emerald-500" />
    ) : cfg.toolKind === 'browser' ? (
      <Globe className="h-4 w-4 text-sky-500" />
    ) : cfg.toolKind === 'http_client' ? (
      <Send className="h-4 w-4 text-violet-500" />
    ) : cfg.toolKind === 'database' ? (
      <Database className="h-4 w-4 text-amber-500" />
    ) : (
      <Eye className="h-4 w-4 text-pink-500" />
    );

  return (
    <Dialog
      open
      onClose={close}
      title={node.title}
      description={
        cfg.toolKind === 'terminal'
          ? cfg.command || (isZh ? '交互式终端工作台' : 'Interactive terminal workbench')
          : cfg.toolKind === 'browser'
            ? cfg.url || 'Browser workbench'
            : cfg.toolKind === 'http_client'
              ? (isZh ? 'HTTP 接口调试工作台' : 'HTTP request workbench')
              : cfg.toolKind === 'database'
                ? 'SQLite Workbench'
                : 'Live Preview Sandbox'
      }
      maxWidthClass="max-w-[960px]"
    >
      <div className="relative">
        <span className="sr-only">{headerIcon}</span>
        {fixPending && <p role="status" className="sr-only">{label('Creating fix node', '正在创建修复节点')}</p>}
        {running && cfg.toolKind !== 'http_client' && <p role="status" className="sr-only">{label('Running tool', '正在运行工具')}</p>}
        {activeRunFeedback && <p role="alert"
          className="border-b border-[var(--border-subtle)] bg-[var(--bg-panel)] px-4 py-2 text-ui-11px text-rose-500">
          {activeRunFeedback.message}
        </p>}
        {cfg.toolKind === 'terminal' && renderTerminal()}
        {cfg.toolKind === 'browser' && renderBrowser()}
        {cfg.toolKind === 'http_client' && renderHttpClient()}
        {cfg.toolKind === 'database' && renderDatabase()}
        {cfg.toolKind === 'live_preview' && renderLivePreview()}
      </div>
    </Dialog>
  );
}
