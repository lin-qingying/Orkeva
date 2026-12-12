import { useState } from 'react';
import { FolderGit2, GitBranch } from 'lucide-react';
import { apiClient } from '../../services/api-client';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useProjectStore } from '../../stores/projectStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n } from '../../subsystems/i18n';
import { useNotificationStore } from '../../subsystems/notifications/notificationStore';
import { RichComposer } from './RichComposer';

export function NewTaskWelcome({ initialProjectId }: { initialProjectId: string | null }) {
  const { t } = useI18n();
  const notify = useNotificationStore((s) => s.notify);
  const projects = useProjectStore((s) => s.projects);
  const createTask = useTaskStore((s) => s.createTask);
  const openTask = useGraphStore((s) => s.openTask);
  const setRoute = useLayoutStore((s) => s.setRoute);

  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(
    initialProjectId ?? projects[0]?.id ?? null,
  );

  const effectiveProjectId = selectedProjectId ?? projects[0]?.id ?? null;
  const activeProject = projects.find((p) => p.id === effectiveProjectId);

  const handleSubmit = async (payload: {
    content: string;
    model: string;
    attachments: Array<{ kind: 'file' | 'node'; label: string; value: string }>;
  }) => {
    try {
      const task = await createTask({
        projectId: effectiveProjectId,
        model: payload.model,
      });
      // Immediately enter the Full Live Graph workspace as soon as a task starts
      setRoute({ kind: 'task', taskId: task.id });
      await openTask(task.id);
      await apiClient.sendChatMessage(task.id, {
        ...payload,
        selectedNodeId: null,
      });
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Failed to start task', { kind: 'error' });
    }
  };

  return (
    <div className="flex h-full w-full flex-col items-center justify-center bg-[var(--bg-app)] px-6">
      <div className="w-full max-w-[660px] -mt-10">
        <div className="mb-6 flex flex-col items-center text-center">
          {activeProject && (
            <div className="mb-3 inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)]">
              <FolderGit2 className="h-3.5 w-3.5 text-[var(--text-muted)]" />
              <span>{activeProject.name}</span>
              {activeProject.gitStatus?.branch && (
                <>
                  <span className="text-[var(--text-muted)]">·</span>
                  <span className="flex items-center gap-1 font-mono text-[11px] text-[var(--text-muted)]">
                    <GitBranch className="h-3 w-3" />
                    {activeProject.gitStatus.branch}
                  </span>
                </>
              )}
            </div>
          )}

          <h1 className="text-[22px] font-semibold tracking-tight text-[var(--text-primary)]">
            {t('welcome.heading')}
          </h1>
        </div>

        <RichComposer
          size="hero"
          projectId={effectiveProjectId}
          onProjectChange={setSelectedProjectId}
          showProjectSelector
          onSubmit={handleSubmit}
          placeholder={t('welcome.placeholder')}
        />
      </div>
    </div>
  );
}
