import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { TaskSummary, ToolNodeKind } from '@orkeva/shared';
import {
  Compass,
  FileDiff,
  FlaskConical,
  Terminal,
  Workflow,
} from 'lucide-react';
import { ActionButton } from '../../components/ui/ActionButton';
import { OrkevaMark } from '../../components/ui/OrkevaMark';
import { useTrackedState } from '../../components/ui/use-tracked-state';
import { apiClient, ChatTaskInstanceChangedError } from '../../services/api-client';
import { markChatTaskInstanceConflict } from './chat-task-instance-conflict';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore, type MainRoute } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { useProjectRegistrationStore } from '../../stores/projectRegistrationStore';
import { RichComposer, type ComposerSubmitPayload, type ComposerSubmission } from './RichComposer';
import { captureOrdinarySend, sendOrdinaryChat, type OrdinaryRetry } from './ordinary-send';
import { spawnToolNodeOnTask } from './spawnToolNode';
import { sameToolReturnSurface } from '../canvas/tool-workbench-session';
import { captureCanvasTaskVisit, isCurrentCanvasTaskVisit } from '../canvas/canvas-task-visit';

type WelcomeOpening = Readonly<{
  kind: 'canvas' | 'tool' | 'submit';
  route: Extract<MainRoute, { kind: 'new_task' }>;
  projectId: string;
}>;

export function NewTaskWelcome() {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const projects = useProjectStore((s) => s.projects);
  const createTask = useTaskStore((s) => s.createTask);
  const openTask = useGraphStore((s) => s.openTask);
  const setSendingMessage = useGraphStore((s) => s.setSendingMessage);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const route = useLayoutStore(s => s.route);

  const [pendingOpening, setPendingOpening, openingAttempt] = useTrackedState<WelcomeOpening | null>(null);
  const mounted = useRef(false);
  const [registrationOwner] = useState(() => Symbol('new-task-composer'));
  const [draftInject, setDraftInject] = useState<{ text: string; seq: number } | null>(null);

  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const selectProject = (id: string | null) => {
    const current = useLayoutStore.getState();
    if (!mounted.current || current.route.kind !== 'new_task' || current.route.projectId === id) return;
    setPendingOpening(null);
    current.selectWelcomeProject(id);
  };

  useEffect(() => () => {
    useProjectRegistrationStore.getState().dismissScope(registrationOwner);
  }, [registrationOwner]);

  const effectiveProjectId = route.kind === 'new_task' ? route.projectId : null;
  const activeProject = projects.find((p) => p.id === effectiveProjectId);
  const dirtyCount = activeProject?.gitStatus?.dirtyCount ?? 0;

  const ownsWelcome = (attempt: WelcomeOpening) => mounted.current && openingAttempt.current === attempt &&
    useLayoutStore.getState().route === attempt.route;

  // One live Welcome visit owns creation across all entry points. Selecting a
  // different project, changing routes (including A→B→A), or unmounting
  // invalidates its authority to issue a follow-up or navigate.
  const beginOpening = (kind: WelcomeOpening['kind']): WelcomeOpening | null => {
    const openingRoute = useLayoutStore.getState().route;
    if (!mounted.current || openingRoute.kind !== 'new_task') return null;
    const projectId = openingRoute.projectId;
    if (!projectId) {
      notify(isZh ? '请先选择项目' : 'Select a project first', { kind: 'error', announce: true });
      return null;
    }
    if (openingAttempt.current && ownsWelcome(openingAttempt.current)) return null;
    const attempt: WelcomeOpening = { kind, route: openingRoute, projectId };
    setPendingOpening(attempt);
    return attempt;
  };
  const finishOpening = (attempt: WelcomeOpening) => {
    if (mounted.current && openingAttempt.current === attempt) setPendingOpening(null);
  };
  const validTask = (task: TaskSummary, projectId: string) => Boolean(task?.id?.trim() &&
    task.projectId === projectId && Number.isFinite(task.createdAt));

  const openingBusy = pendingOpening !== null && pendingOpening.route === route && pendingOpening.projectId === effectiveProjectId;
  const blankBusy = openingBusy && pendingOpening.kind === 'canvas';
  const openCanvasLabel = isZh ? '打开活图画布' : 'Open canvas';

  const openWorkspace = async (attempt: WelcomeOpening, toolKind?: ToolNodeKind) => {
    const { projectId } = attempt;
    let destination: { route: Extract<MainRoute, { kind: 'task' }>; task: TaskSummary; visit: number } | null = null;
    const ownsDestination = (requireLoaded: boolean) => {
      if (!destination || useLayoutStore.getState().route !== destination.route) return false;
      const current = useGraphStore.getState();
      const record = current.activeTask;
      return current.activeTaskId === destination.task.id && current.getTaskVisit() === destination.visit &&
        (!record || record.createdAt === destination.task.createdAt && record.projectId === projectId) &&
        (!requireLoaded || (!current.loadingTask && Boolean(record)));
    };
    const taskStillExists = (task: TaskSummary) => useTaskStore.getState().tasks.some(record =>
      record.id === task.id && record.createdAt === task.createdAt && record.projectId === projectId && !record.archived);
    try {
      if (!ownsWelcome(attempt)) return;
      const task = await createTask({ projectId, title: toolKind
        ? (isZh ? '工具工作台' : 'Tool workbench') : (isZh ? '自由画布' : 'Blank canvas') });
      // A confirmed task remains in the sidebar. A retired Welcome must not
      // append a tool to it, select it, or disturb the newer view.
      if (!ownsWelcome(attempt)) return;
      if (!validTask(task, projectId) || !taskStillExists(task)) throw new Error('Unconfirmed task identity');
      const node = toolKind ? await spawnToolNodeOnTask(task.id, toolKind, isZh) : null;
      if (!ownsWelcome(attempt)) return;
      if (!taskStillExists(task) || (toolKind && (!node?.id?.trim() || node.type !== 'tool' || node.toolConfig?.toolKind !== toolKind))) {
        throw new Error('Unconfirmed tool target');
      }
      setForceCanvasTask(task.id);
      const route = { kind: 'task', taskId: task.id } as const;
      setRoute(route);
      if (useLayoutStore.getState().route !== route) return;
      const opened = openTask(task.id, task.createdAt);
      destination = { route, task, visit: useGraphStore.getState().getTaskVisit() };
      await opened;
      if (!ownsDestination(true)) {
        if (ownsDestination(false)) throw new Error('Unconfirmed task detail');
        return;
      }
      if (node && toolKind) {
        const current = useGraphStore.getState();
        const confirmed = current.graph?.taskId === task.id && current.graph.nodes.find(item => item.id === node.id &&
          item.type === 'tool' && item.toolConfig?.toolKind === toolKind);
        const graphVisit = captureCanvasTaskVisit(current);
        if (!confirmed || !graphVisit) throw new Error('Unconfirmed tool detail');
        // A direct tool command opens its workbench, not a second inspector
        // behind it. Do not replace a surface the user has already opened.
        if (current.selectedNodeId || current.selectedEdgeId || current.boxMoveSelection ||
            current.reviewInputInspection || current.nodeComposerRequest || current.activeToolWorkbenchNodeId) return;
        const latest = useGraphStore.getState();
        if (ownsDestination(true) && isCurrentCanvasTaskVisit(graphVisit, latest) && sameToolReturnSurface(current, latest) &&
            !latest.nodeComposerRequest &&
            latest.graph?.nodes.some(item => item.id === confirmed.id && item.type === 'tool' && item.toolConfig?.toolKind === toolKind)) {
          openToolWorkbench(node.id);
        }
      }
    } catch {
      if (ownsWelcome(attempt) || ownsDestination(false)) {
        notify(toolKind ? (isZh ? '无法打开工具工作台' : 'Could not open tool workbench')
          : (isZh ? '无法打开活图画布' : 'Could not open canvas'), { kind: 'error', announce: true });
      }
    } finally { finishOpening(attempt); }
  };
  const handleOpenBlankCanvas = () => {
    const attempt = beginOpening('canvas');
    if (!attempt) return false;
    void openWorkspace(attempt);
    return true;
  };
  const handleSpawnToolNode = (toolKind: ToolNodeKind) => {
    const attempt = beginOpening('tool');
    if (!attempt) return false;
    void openWorkspace(attempt, toolKind);
    return true;
  };

  const handleSubmit = async (payload: ComposerSubmitPayload, submission: ComposerSubmission) => {
    const attempt = beginOpening('submit');
    if (!attempt) return false;
    const { projectId } = attempt;
    try {
      const task = await createTask({ projectId, model: payload.model });
      if (!validTask(task, projectId)) {
        if (ownsWelcome(attempt)) notify(isZh ? '无法确认新任务。草稿尚未发送。' : 'The new task could not be confirmed. Your draft has not been sent.', { kind: 'error', announce: true });
        return false;
      }
      // A completed create belongs to its exact task even after navigation.
      // The retired welcome may not open the task or begin a second request.
      const activeWelcome = ownsWelcome(attempt);
      const handoff = submission.transferToTask(task, activeWelcome);
      if (!handoff) {
        if (activeWelcome) notify(isZh ? '未能移交草稿。未发送消息。' : 'Could not transfer the draft. No message was sent.', {kind:'error', announce:true});
        return false;
      }
      if (!activeWelcome) return false;
      // From this point, both the submitted snapshot and any newer authoring
      // belong to the newly created task. Its shared draft lease survives docking,
      // leaving and reopening, even if the original composer unmounts.
      setForceCanvasTask(null);
      setRoute({ kind: 'task', taskId: task.id });
      const opened = openTask(task.id, task.createdAt);
      const visit = useGraphStore.getState().getTaskVisit();
      const ownsTaskVisit = () => {
        const route = useLayoutStore.getState().route;
        const now = useGraphStore.getState();
        return route.kind === 'task' && route.taskId === task.id && now.activeTaskId === task.id &&
          now.activeTask?.createdAt === task.createdAt && now.getTaskVisit() === visit && !now.loadingTask;
      };
      const ownsTask = () => ownsTaskVisit() && useGraphStore.getState().activeTask?.projectId === projectId;
      let attempted = false, accepted = false;
      let retry: OrdinaryRetry | undefined;
      try {
        await opened;
        if (!ownsTask()) return true; // transferred, not sent
        setSendingMessage(true);
        const hydratedAttachments = await Promise.all(payload.attachments.map(async att => {
          if (att.kind === 'image' && att.assetUrl?.startsWith('data:')) {
            try {
              const { asset } = await apiClient.uploadTaskAsset(task.id, {
                dataUrl: att.assetUrl, fileName: att.label, mimeType: att.mimeType,
              });
              return { ...att, value: asset.assetUrl, assetUrl: asset.assetUrl };
            } catch { return att; }
          }
          return att;
        }));
        if (!ownsTask()) return true;
        const scope = captureOrdinarySend(useGraphStore.getState());
        if (!scope || !ownsTask()) return true;
        attempted = true;
        const result = await sendOrdinaryChat(scope, {
          ...payload, attachments: hydratedAttachments, selectedNodeId: null,
        }, submission.retry);
        accepted = result.accepted;
        retry = result.retry;
        if (ownsTask()) {
          if (result.cancelled) notify(isZh ? '生成已取消。' : 'Generation was cancelled.', { kind: 'info', announce: true });
          else if (!accepted) notify(isZh ? '消息未获确认，草稿已保留。请检查对话后重试。'
            : 'The message was not confirmed. Your draft is retained; check the conversation before retrying.', { kind: 'error', announce: true });
          else if (result.recordedOnly) notify(isZh ? '消息已记录，回复尚未确认。请查看对话。'
            : 'Your message was recorded; the reply is not confirmed. Check the conversation.', { kind: 'warning', announce: true });
          else if (result.assistantMessage?.actionCards.length === 0 && /失败|尚未配置/.test(result.assistantMessage.content)) {
            notify(result.assistantMessage.content, { kind: 'error', announce: true });
          }
        }
      } catch (err) {
        if (err instanceof ChatTaskInstanceChangedError) markChatTaskInstanceConflict(task);
        else if (ownsTask()) notify(isZh ? '消息未获确认，草稿已保留。请检查对话后重试。'
          : 'The message was not confirmed. Your draft is retained; check the conversation before retrying.', { kind: 'error', announce: true });
      } finally {
        handoff.finish(accepted, attempted, retry);
        if (ownsTaskVisit()) setSendingMessage(false);
      }
      return true; // the original editor deliberately transferred its draft
    } catch {
      if (ownsWelcome(attempt)) notify(isZh ? '无法创建任务，草稿已保留。' : 'Could not create the task. Your draft is retained.', { kind: 'error', announce: true });
      return false;
    } finally {
      finishOpening(attempt);
    }
  };

  const injectPrompt = (text: string) => {
    setDraftInject((prev) => ({ text, seq: (prev?.seq ?? 0) + 1 }));
  };

  return (
    <div className="@container/welcome flex h-full w-full flex-col items-center justify-center bg-[var(--bg-app)]">
      <div className="-mt-12 w-[calc(100%-1rem)] max-w-[700px] @min-[360px]/welcome:w-[calc(100%-3rem)]">
        {/* Clean Centered Brand Title */}
        <div className="mb-7 flex flex-col items-center text-center">
          <div className="flex items-center gap-2.5">
            <OrkevaMark size={28} className="shrink-0" />
            <h1 className="text-ui-26px font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
              {isZh ? '今天想构建什么？' : 'What are we building today?'}
            </h1>
          </div>
        </div>

        {/* Sculpted Two-Tier Composer */}
        <RichComposer
          size="hero"
          projectId={effectiveProjectId}
          onProjectChange={selectProject}
          onAddProject={(trigger) => {
            useProjectRegistrationStore.getState().start({
              returnFocus: trigger,
              scope: { owner: registrationOwner, onCreated: project => selectProject(project.id) },
            });
          }}
          showProjectSelector
          showModeSelector
          externalDraft={draftInject}
          openingBusy={openingBusy}
          onOpenCanvas={handleOpenBlankCanvas}
          onSpawnToolNode={handleSpawnToolNode}
          onSubmit={handleSubmit}
          placeholder={
            isZh
              ? '描述目标，/ 调用指令，@ 引用仓库文件…'
              : 'Describe your goal, / for commands, @ for files…'
          }
        />

        {/* Quiet Monochrome Workspace Starter Pills */}
        <div className="mt-3.5 flex flex-wrap items-center justify-center gap-1.5">
          {dirtyCount > 0 && (
            <ActionButton label={isZh ? `审查改动 (${dirtyCount})` : `Review diff (${dirtyCount})`} variant="plain" icon={<FileDiff className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
              type="button"
              onClick={() =>
                injectPrompt(
                  isZh
                    ? '帮我审查当前仓库所有未提交的代码改动，指出潜在 Bug 与边界风险。'
                    : 'Review all uncommitted changes in this repository for bugs and edge cases.',
                )
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-ui-12px text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]" />
          )}

          <ActionButton label={isZh ? '梳理项目架构' : 'Explore codebase'} variant="plain" icon={<Compass className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
            type="button"
            onClick={() =>
              injectPrompt(
                isZh
                  ? '帮我梳理这个项目的整体架构、核心目录职责与主运行流程。'
                  : 'Explore and map the repository architecture, core directories, and main flow.',
              )
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-ui-12px text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]" />

          <ActionButton label={isZh ? '补充并运行测试' : 'Write & verify tests'} variant="plain" icon={<FlaskConical className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
            type="button"
            onClick={() =>
              injectPrompt(
                isZh
                  ? '检查当前测试覆盖情况，为核心模块补充单元测试并运行验证。'
                  : 'Audit test coverage, add unit tests for core modules, and verify them.',
              )
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-ui-12px text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]" />

          <ActionButton label={isZh ? '启动服务与预览' : 'Run & preview'} variant="plain" icon={<Terminal className="h-3.5 w-3.5 text-[var(--text-muted)]" />}
            type="button"
            onClick={() =>
              injectPrompt(
                isZh
                  ? '在画布上创建一个实时终端节点启动项目开发服务，并连接内置浏览器进行预览。'
                  : 'Create a live terminal node to start the dev server and connect a browser preview node.',
              )
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-ui-12px text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]" />

          <ActionButton label={openCanvasLabel} tooltip={false} variant="plain" size="xs"
            aria-busy={blankBusy || undefined} aria-disabled={openingBusy || undefined}
            onClick={() => void handleOpenBlankCanvas()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-ui-12px text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)] aria-disabled:opacity-60">
            <Workflow aria-hidden="true" className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{openCanvasLabel}</span>
          </ActionButton>
        </div>
      </div>
    </div>
  );
}
