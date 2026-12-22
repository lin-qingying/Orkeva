import { useEffect, useRef, useState } from 'react';
import type { ToolNodeKind } from '@orkeva/shared';
import {
  Compass,
  FileDiff,
  FlaskConical,
  Terminal,
  Workflow,
} from 'lucide-react';
import { OrkevaMark } from '../../components/ui/OrkevaMark';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { useProjectRegistrationStore } from '../../stores/projectRegistrationStore';
import { RichComposer, type ComposerSubmitPayload } from './RichComposer';
import { spawnToolNodeOnTask } from './spawnToolNode';

export function NewTaskWelcome({ initialProjectId }: { initialProjectId: string | null }) {
  const { locale } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);
  const projects = useProjectStore((s) => s.projects);
  const createTask = useTaskStore((s) => s.createTask);
  const openTask = useGraphStore((s) => s.openTask);
  const setSendingMessage = useGraphStore((s) => s.setSendingMessage);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const selectNode = useGraphStore((s) => s.selectNode);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const setRoute = useLayoutStore((s) => s.setRoute);

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(initialProjectId ?? null);
  const [registrationOwner] = useState(() => Symbol('new-task-composer'));
  const [draftInject, setDraftInject] = useState<{ text: string; seq: number } | null>(null);
  const submittingRef = useRef(false);

  useEffect(() => {
    setSelectedProjectId(initialProjectId ?? null);
  }, [initialProjectId]);

  useEffect(() => () => {
    useProjectRegistrationStore.getState().dismissScope(registrationOwner);
  }, [registrationOwner]);

  const effectiveProjectId = selectedProjectId;
  const activeProject = projects.find((p) => p.id === effectiveProjectId);
  const dirtyCount = activeProject?.gitStatus?.dirtyCount ?? 0;

  const ensureProject = () => {
    if (effectiveProjectId) return true;
    notify(isZh ? '请先选择项目' : 'Select a project first', { kind: 'error' });
    return false;
  };

  const handleOpenBlankCanvas = async () => {
    if (!ensureProject()) return;
    try {
      const task = await createTask({
        projectId: effectiveProjectId,
        title: isZh ? '自由画布' : 'Blank canvas',
      });
      setForceCanvasTask(task.id);
      setRoute({ kind: 'task', taskId: task.id });
      await openTask(task.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to open canvas', { kind: 'error' });
    }
  };

  const handleSpawnToolNode = async (toolKind: ToolNodeKind) => {
    if (!ensureProject()) return;
    try {
      const task = await createTask({
        projectId: effectiveProjectId,
        title: isZh ? '工具工作台' : 'Tool workbench',
      });
      const node = await spawnToolNodeOnTask(task.id, toolKind, isZh);
      setForceCanvasTask(task.id);
      setRoute({ kind: 'task', taskId: task.id });
      await openTask(task.id);
      selectNode(node.id);
      openToolWorkbench(node.id);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to open tool node', { kind: 'error' });
    }
  };

  const handleSubmit = async (payload: ComposerSubmitPayload) => {
    if (submittingRef.current || !ensureProject()) return;
    submittingRef.current = true;
    setSendingMessage(true);
    try {
      const task = await createTask({
        projectId: effectiveProjectId,
        model: payload.model,
      });

      // Persist any pasted dataUrl images onto the new task's local asset store
      const hydratedAttachments = await Promise.all(
        payload.attachments.map(async (att) => {
          if (att.kind === 'image' && att.assetUrl?.startsWith('data:')) {
            try {
              const { asset } = await apiClient.uploadTaskAsset(task.id, {
                dataUrl: att.assetUrl,
                fileName: att.label,
                mimeType: att.mimeType,
              });
              return { ...att, value: asset.assetUrl, assetUrl: asset.assetUrl };
            } catch {
              return att;
            }
          }
          return att;
        }),
      );

      setForceCanvasTask(null);
      setRoute({ kind: 'task', taskId: task.id });
      await openTask(task.id);
      setSendingMessage(true);
      try {
        const res = await apiClient.sendChatMessage(task.id, {
          content: payload.content,
          model: payload.model,
          reasoningEffort: payload.reasoningEffort,
          executionMode: payload.executionMode,
          modeHint: payload.modeHint,
          attachments: hydratedAttachments,
          selectedNodeId: null,
        });
        if (useGraphStore.getState().activeTaskId === task.id && res.messages) {
          useGraphStore.getState().replaceMessages(res.messages);
        }
        if (
          res.assistantMessage.actionCards.length === 0 &&
          /失败|尚未配置/.test(res.assistantMessage.content)
        ) {
          notify(res.assistantMessage.content, { kind: 'error' });
        }
      } finally {
        if (useGraphStore.getState().activeTaskId === task.id) {
          setSendingMessage(false);
        }
      }
    } catch (err) {
      setSendingMessage(false);
      notify(err instanceof Error ? err.message : 'Failed to start task', { kind: 'error' });
      throw err;
    } finally {
      submittingRef.current = false;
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
            <h1 className="text-[26px] font-semibold tracking-[-0.025em] text-[var(--text-primary)]">
              {isZh ? '今天想构建什么？' : 'What are we building today?'}
            </h1>
          </div>
        </div>

        {/* Sculpted Two-Tier Composer */}
        <RichComposer
          size="hero"
          projectId={effectiveProjectId}
          onProjectChange={setSelectedProjectId}
          onAddProject={(trigger) => {
            useProjectRegistrationStore.getState().start({
              returnFocus: trigger,
              scope: { owner: registrationOwner, onCreated: project => setSelectedProjectId(project.id) },
            });
          }}
          showProjectSelector
          showModeSelector
          externalDraft={draftInject}
          onOpenCanvas={() => void handleOpenBlankCanvas()}
          onSpawnToolNode={(kind) => void handleSpawnToolNode(kind)}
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
            <button
              type="button"
              onClick={() =>
                injectPrompt(
                  isZh
                    ? '帮我审查当前仓库所有未提交的代码改动，指出潜在 Bug 与边界风险。'
                    : 'Review all uncommitted changes in this repository for bugs and edge cases.',
                )
              }
              className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
            >
              <FileDiff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>
                {isZh ? `审查改动 (${dirtyCount})` : `Review diff (${dirtyCount})`}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={() =>
              injectPrompt(
                isZh
                  ? '帮我梳理这个项目的整体架构、核心目录职责与主运行流程。'
                  : 'Explore and map the repository architecture, core directories, and main flow.',
              )
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
          >
            <Compass className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{isZh ? '梳理项目架构' : 'Explore codebase'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              injectPrompt(
                isZh
                  ? '检查当前测试覆盖情况，为核心模块补充单元测试并运行验证。'
                  : 'Audit test coverage, add unit tests for core modules, and verify them.',
              )
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
          >
            <FlaskConical className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{isZh ? '补充并运行测试' : 'Write & verify tests'}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              injectPrompt(
                isZh
                  ? '在画布上创建一个实时终端节点启动项目开发服务，并连接内置浏览器进行预览。'
                  : 'Create a live terminal node to start the dev server and connect a browser preview node.',
              )
            }
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
          >
            <Terminal className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{isZh ? '启动服务与预览' : 'Run & preview'}</span>
          </button>

          <button
            type="button"
            onClick={() => void handleOpenBlankCanvas()}
            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-composer)] px-3 py-1.5 text-[12px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
          >
            <Workflow className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span>{isZh ? '打开活图画布' : 'Open canvas'}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
