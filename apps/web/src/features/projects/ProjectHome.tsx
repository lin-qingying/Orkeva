import { useEffect, useRef, useState } from 'react';
import type { ToolNodeKind } from '@orkeva/shared';
import {
  ExternalLink,
  FileText,
  FolderGit2,
  GitBranch,
  Pencil,
  Save,
  Trash2,
} from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ConfirmDialog } from '../../components/ui/ConfirmDialog';
import { Dialog } from '../../components/ui/Dialog';
import { Input, Textarea } from '../../components/ui/Input';
import { ModelSelect } from '../../components/ui/ModelSelect';
import { apiClient } from '../../services/api-client';
import { platformBridge } from '../../services/platform-bridge';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { RichComposer, type ComposerSubmitPayload } from '../chat/RichComposer';
import { spawnToolNodeOnTask } from '../chat/spawnToolNode';

export function ProjectHome({ projectId }: { projectId: string }) {
  const { t, locale, formatDateTime } = useI18n();
  const isZh = locale === 'zh-CN';
  const notify = useNotificationStore((s) => s.notify);

  const projects = useProjectStore((s) => s.projects);
  const updateProject = useProjectStore((s) => s.updateProject);
  const deleteProject = useProjectStore((s) => s.deleteProject);
  const tasks = useTaskStore((s) => s.tasks);
  const loadTasks = useTaskStore((s) => s.loadTasks);
  const createTask = useTaskStore((s) => s.createTask);
  const openTask = useGraphStore((s) => s.openTask);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);
  const activeProject = useGraphStore((s) => s.activeProject);
  const startingRef = useRef(false);
  const setSendingMessage = useGraphStore((s) => s.setSendingMessage);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const selectNode = useGraphStore((s) => s.selectNode);
  const openToolWorkbench = useGraphStore((s) => s.openToolWorkbench);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const setFilePreview = useLayoutStore((s) => s.setFilePreview);

  const project = projects.find((p) => p.id === projectId);
  const projectTasks = tasks.filter((x) => x.projectId === projectId);

  const [instructions, setInstructions] = useState(project?.instructions ?? '');
  const [defaultModel, setDefaultModel] = useState(project?.defaultModel ?? '');
  const [saving, setSaving] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [nameDraft, setNameDraft] = useState(project?.name ?? '');
  const [descDraft, setDescDraft] = useState(project?.description ?? '');

  useEffect(() => {
    setInstructions(project?.instructions ?? '');
    setDefaultModel(project?.defaultModel ?? '');
    setNameDraft(project?.name ?? '');
    setDescDraft(project?.description ?? '');
  }, [project?.id, project?.instructions, project?.defaultModel, project?.name, project?.description]);

  if (!project) {
    return (
      <div className="flex h-full items-center justify-center text-[13px] text-[var(--text-muted)]">
        {t('common.empty')}
      </div>
    );
  }

  const handleSave = async () => {
    setSaving(true);
    try {
      await updateProject(project.id, { instructions, defaultModel });
      notify(t('settings.saved'), { kind: 'success' });
    } finally {
      setSaving(false);
    }
  };

  const handleSaveMeta = async () => {
    const trimmed = nameDraft.trim();
    if (!trimmed) return;
    await updateProject(project.id, { name: trimmed, description: descDraft.trim() });
    setEditOpen(false);
    notify(t('settings.saved'), { kind: 'success' });
  };

  const handleOpenBlankCanvas = async () => {
    try {
      const task = await createTask({
        projectId: project.id,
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
    try {
      const task = await createTask({
        projectId: project.id,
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

  const handleStartTask = async (payload: ComposerSubmitPayload) => {
    if (startingRef.current) return;
    startingRef.current = true;
    setSendingMessage(true);
    try {
      const task = await createTask({ projectId: project.id, model: payload.model });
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
          ...payload,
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
      startingRef.current = false;
    }
  };

  return (
    <div className="h-full overflow-y-auto bg-[var(--bg-app)] px-8 py-7">
      <div className="mx-auto max-w-[1000px]">
        {/* Header */}
        <div className="mb-7 flex flex-wrap items-start justify-between gap-4 border-b border-[var(--border-subtle)] pb-5">
          <div className="min-w-0">
            <div className="mb-1.5 flex items-center gap-2.5">
              <span className="flex h-8 w-8 items-center justify-center rounded-xl border border-[var(--border-default)] bg-[var(--bg-surface)] text-[var(--text-secondary)]">
                <FolderGit2 className="h-4 w-4" />
              </span>
              <h1 className="text-[19px] font-semibold tracking-tight text-[var(--text-primary)]">
                {project.name}
              </h1>
              {project.gitStatus?.isGitRepo && (
                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--text-secondary)]">
                  <GitBranch className="h-3 w-3 text-emerald-500" />
                  {project.gitStatus.branch}
                  {project.gitStatus.dirtyCount > 0 && (
                    <span className="text-amber-500">· {project.gitStatus.dirtyCount}</span>
                  )}
                </span>
              )}
            </div>
            <p className="font-mono text-[12px] text-[var(--text-muted)]">{project.repoPath}</p>
            {project.description && (
              <p className="mt-1 text-[12.5px] text-[var(--text-secondary)]">{project.description}</p>
            )}
          </div>

          <div className="flex items-center gap-2">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                setNameDraft(project.name);
                setDescDraft(project.description);
                setEditOpen(true);
              }}
            >
              <Pencil className="h-3.5 w-3.5" />
              <span>{t('common.edit')}</span>
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => platformBridge.openInExternalIde(project.repoPath)}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              <span>{t('common.openInIde')}</span>
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setConfirmDelete(true)}>
              <Trash2 className="h-3.5 w-3.5 text-rose-500" />
              <span>{t('common.remove')}</span>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-7 lg:grid-cols-12">
          {/* Left: Composer & Tasks */}
          <div className="space-y-6 lg:col-span-7">
            <RichComposer
              projectId={project.id}
              showModeSelector
              onOpenCanvas={() => void handleOpenBlankCanvas()}
              onSpawnToolNode={(kind) => void handleSpawnToolNode(kind)}
              onSubmit={handleStartTask}
              placeholder={
                isZh
                  ? '描述你想要构建的内容，/ 调用指令，@ 引用文件'
                  : 'Describe what you want to build, / for commands, @ for files'
              }
            />

            <div>
              <div className="mb-2.5 text-[11.5px] font-medium text-[var(--text-muted)]">
                {t('project.tasks')} ({projectTasks.length})
              </div>

              {projectTasks.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-default)] px-5 py-9 text-center text-[12.5px] text-[var(--text-muted)]">
                  {t('sidebar.noProjectTasks')}
                </div>
              ) : (
                <div className="space-y-1.5">
                  {projectTasks.map((task) => (
                    <button
                      key={task.id}
                      type="button"
                      onClick={() => {
                        setRoute({ kind: 'task', taskId: task.id });
                        void openTask(task.id);
                      }}
                      style={{ paddingTop: 'var(--row-py)', paddingBottom: 'var(--row-py)' }}
                      className="flex w-full cursor-pointer items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 text-left transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)]"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-[13px] font-medium text-[var(--text-primary)]">
                          {task.title}
                        </div>
                        <div className="mt-0.5 flex items-center gap-2 font-mono text-[11px] text-[var(--text-muted)]">
                          <span>
                            {isZh ? `${task.nodeCount} 个节点` : `${task.nodeCount} nodes`}
                          </span>
                          <span>·</span>
                          <span>{formatDateTime(task.updatedAt)}</span>
                        </div>
                      </div>
                      <span className="shrink-0 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10.5px] text-[var(--text-secondary)]">
                        {task.status}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Right: Project Instructions & Detected Docs */}
          <div className="space-y-4 lg:col-span-5">
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="mb-2.5 flex items-center justify-between">
                <h2 className="text-[13px] font-semibold text-[var(--text-primary)]">
                  {t('project.instructions')}
                </h2>
                <Button
                  variant="secondary"
                  size="xs"
                  disabled={saving}
                  onClick={() => void handleSave()}
                >
                  <Save className="h-3 w-3" />
                  <span>{saving ? t('common.saving') : t('common.save')}</span>
                </Button>
              </div>

              <Textarea
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                rows={7}
                placeholder={t('project.instructionsPlaceholder')}
              />

              <div className="mt-3 flex items-center justify-between border-t border-[var(--border-subtle)] pt-3">
                <span className="text-[12px] text-[var(--text-secondary)]">
                  {t('project.defaultModel')}
                </span>
                <ModelSelect
                  value={defaultModel}
                  onChange={setDefaultModel}
                  allowUnset
                  size="xs"
                  align="right"
                  className="w-[180px]"
                />
              </div>
            </div>

            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
              <div className="mb-2.5 text-[13px] font-semibold text-[var(--text-primary)]">
                {t('project.detectedDocs')}
              </div>
              {project.detectedDocs.length === 0 ? (
                <p className="text-[12px] text-[var(--text-muted)]">{t('project.noDocs')}</p>
              ) : (
                <div className="space-y-1.5">
                  {project.detectedDocs.map((doc) => (
                    <button
                      key={doc}
                      type="button"
                      onClick={() => setFilePreview({ projectId: project.id, path: doc })}
                      className="flex w-full cursor-pointer items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-input)] px-3 py-2 font-mono text-[11.5px] text-[var(--text-secondary)] transition hover:border-[var(--border-default)] hover:text-[var(--text-primary)]"
                    >
                      <FileText className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                      <span>{doc}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      <Dialog
        open={editOpen}
        onClose={() => setEditOpen(false)}
        title={t('project.editTitle')}
        maxWidthClass="max-w-[440px]"
      >
        <div className="space-y-4 p-5">
          <div>
            <label className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
              {t('project.nameLabel')}
            </label>
            <Input
              autoFocus
              value={nameDraft}
              onChange={(e) => setNameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') void handleSaveMeta();
              }}
            />
          </div>
          <div>
            <label className="mb-1.5 block text-[12px] text-[var(--text-secondary)]">
              {t('project.descLabel')}
            </label>
            <Textarea
              rows={3}
              value={descDraft}
              onChange={(e) => setDescDraft(e.target.value)}
              placeholder={t('project.descPlaceholder')}
            />
          </div>
          <div className="flex justify-end gap-2 pt-1">
            <Button variant="ghost" size="sm" onClick={() => setEditOpen(false)}>
              {t('common.cancel')}
            </Button>
            <Button
              variant="primary"
              size="sm"
              disabled={!nameDraft.trim()}
              onClick={() => void handleSaveMeta()}
            >
              {t('common.save')}
            </Button>
          </div>
        </div>
      </Dialog>

      <ConfirmDialog
        open={confirmDelete}
        title={t('project.deleteTitle')}
        description={t('project.deleteDesc')}
        confirmLabel={t('common.remove')}
        cancelLabel={t('common.cancel')}
        danger
        onClose={() => setConfirmDelete(false)}
        onConfirm={() => {
          void deleteProject(project.id)
            .then(() => {
              if (activeProject?.id === project.id) clearActiveTask();
              void loadTasks();
              setRoute({ kind: 'new_task', projectId: null });
              notify(t('common.remove'), { kind: 'info' });
            })
            .catch((err) =>
              notify(err instanceof Error ? err.message : 'Failed to delete project', {
                kind: 'error',
              }),
            );
        }}
      />
    </div>
  );
}
