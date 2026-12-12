import { useMemo, useState } from 'react';
import {
  FileDiff,
  MessageSquare,
  PanelLeftOpen,
  Pause,
  Play,
} from 'lucide-react';
import { Kbd } from '../components/ui/Kbd';
import { Tooltip } from '../components/ui/Tooltip';
import { apiClient } from '../services/api-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n } from '../subsystems/i18n';
import { formatCombo, getEffectiveCombo } from '../subsystems/keybindings/registry';

export function TitleBar() {
  const { t } = useI18n();
  const keybindings = useSettingsStore((s) => s.settings?.keybindings);

  const sidebarOpen = useLayoutStore((s) => s.sidebarOpen);
  const toggleSidebar = useLayoutStore((s) => s.toggleSidebar);
  const route = useLayoutStore((s) => s.route);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const assistantOpen = useLayoutStore((s) => s.assistantOpen);
  const toggleAssistant = useLayoutStore((s) => s.toggleAssistant);
  const setChangesDrawerOpen = useLayoutStore((s) => s.setChangesDrawerOpen);

  const projects = useProjectStore((s) => s.projects);
  const updateTask = useTaskStore((s) => s.updateTask);

  const activeTask = useGraphStore((s) => s.activeTask);
  const activeProject = useGraphStore((s) => s.activeProject);
  const graph = useGraphStore((s) => s.graph);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');

  const diffSummary = useMemo(() => {
    let insertions = 0;
    let deletions = 0;
    let files = 0;
    for (const n of graph?.nodes ?? []) {
      if (n.artifact) {
        insertions += n.artifact.insertions;
        deletions += n.artifact.deletions;
        files += n.artifact.filesChanged;
      }
    }
    return { insertions, deletions, files };
  }, [graph]);

  const currentProject =
    route.kind === 'project'
      ? projects.find((p) => p.id === route.projectId)
      : activeProject ??
        projects.find((p) => p.id === (route.kind === 'new_task' ? route.projectId : null));

  const commitTitle = async () => {
    setEditingTitle(false);
    const trimmed = titleDraft.trim();
    if (!trimmed || !activeTask || trimmed === activeTask.title) return;
    await updateTask(activeTask.id, { title: trimmed });
  };

  const assistantShortcut = formatCombo(getEffectiveCombo('toggleAssistant', keybindings));
  const isRunning = graph?.status === 'running';
  const isPaused = graph?.status === 'paused';

  return (
    <header className="flex h-[44px] shrink-0 items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-app)] px-3 select-none">
      {/* Left: Sidebar Toggle + Breadcrumb */}
      <div className="flex min-w-0 items-center gap-2">
        {!sidebarOpen && (
          <Tooltip content={t('sidebar.expand')}>
            <button
              type="button"
              onClick={toggleSidebar}
              aria-label={t('sidebar.expand')}
              className="cursor-pointer rounded-lg p-1.5 text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              <PanelLeftOpen className="h-4 w-4" />
            </button>
          </Tooltip>
        )}

        <div className="flex min-w-0 items-center gap-1.5 text-[12.5px]">
          {currentProject && (
            <button
              type="button"
              onClick={() => setRoute({ kind: 'project', projectId: currentProject.id })}
              className="max-w-[160px] shrink-0 cursor-pointer truncate rounded-md px-1.5 py-0.5 text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
            >
              {currentProject.name}
            </button>
          )}

          {route.kind === 'task' && activeTask && (
            <>
              <span className="text-[var(--text-muted)]">/</span>
              {editingTitle ? (
                <input
                  type="text"
                  autoFocus
                  value={titleDraft}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onBlur={() => void commitTitle()}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void commitTitle();
                    if (e.key === 'Escape') setEditingTitle(false);
                  }}
                  className="w-56 rounded-md bg-[var(--bg-input)] px-2 py-0.5 text-[12.5px] font-medium text-[var(--text-primary)] outline-none ring-1 ring-[var(--border-strong)]"
                />
              ) : (
                <button
                  type="button"
                  onDoubleClick={() => {
                    setTitleDraft(activeTask.title);
                    setEditingTitle(true);
                  }}
                  className="max-w-[280px] cursor-text truncate rounded-md px-1.5 py-0.5 font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                >
                  {activeTask.title}
                </button>
              )}
            </>
          )}

          {route.kind === 'new_task' && (
            <>
              {currentProject && <span className="text-[var(--text-muted)]">/</span>}
              <span className="px-1 font-medium text-[var(--text-primary)]">
                {t('titlebar.newTask')}
              </span>
            </>
          )}
        </div>
      </div>

      {/* Right: Graph Assistant Trigger + Changes + Pause/Resume */}
      <div className="flex shrink-0 items-center gap-2">
        {route.kind === 'task' && (
          <button
            type="button"
            onClick={toggleAssistant}
            className={`flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[12px] transition ${
              assistantOpen
                ? 'border-[var(--border-strong)] bg-[var(--bg-elevated)] text-[var(--text-primary)]'
                : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-default)] hover:text-[var(--text-primary)]'
            }`}
          >
            <MessageSquare className="h-3.5 w-3.5" />
            <span>{t('titlebar.assistant')}</span>
            <Kbd>{assistantShortcut}</Kbd>
          </button>
        )}

        {route.kind === 'task' && diffSummary.files > 0 && (
          <button
            type="button"
            onClick={() => setChangesDrawerOpen(true)}
            className="tabular-nums flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-[11px] transition hover:border-[var(--border-default)] hover:bg-[var(--bg-elevated)]"
          >
            <FileDiff className="h-3.5 w-3.5 text-[var(--text-muted)]" />
            <span className="text-emerald-500 dark:text-emerald-400">+{diffSummary.insertions}</span>
            <span className="text-rose-500 dark:text-rose-400">-{diffSummary.deletions}</span>
            <span className="text-[var(--text-muted)]">· {diffSummary.files}f</span>
          </button>
        )}

        {route.kind === 'task' && activeTask && (isRunning || isPaused) && (
          <button
            type="button"
            onClick={() => {
              if (isRunning) void apiClient.pauseGraph(activeTask.id);
              else void apiClient.resumeGraph(activeTask.id);
            }}
            className="flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-elevated)]"
          >
            {isRunning ? <Pause className="h-3 w-3" /> : <Play className="h-3 w-3" />}
            <span>{isRunning ? t('titlebar.pause') : t('titlebar.resume')}</span>
          </button>
        )}
      </div>
    </header>
  );
}
