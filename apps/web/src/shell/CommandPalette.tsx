import { useEffect, useMemo, useRef, useState } from 'react';
import {
  FileDiff,
  FolderGit2,
  FolderPlus,
  Layers,
  LayoutGrid,
  MessageSquare,
  Plus,
  Redo2,
  Search,
  Settings,
  Square,
  Undo2,
} from 'lucide-react';
import { Dialog } from '../components/ui/Dialog';
import { Kbd } from '../components/ui/Kbd';
import { editorCurrent, getEditorOrigin, useEditorOrigin } from '../features/canvas/editorOrigin';
import { apiClient } from '../services/api-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n } from '../subsystems/i18n';
import { formatCombo, getEffectiveCombo } from '../subsystems/keybindings/registry';

interface PaletteItem {
  id: string;
  group: string;
  label: string;
  sublabel?: string;
  shortcut?: string;
  icon: typeof Search;
  action: () => void;
}

export function CommandPalette() {
  const { t } = useI18n();
  const keybindings = useSettingsStore((s) => s.settings?.keybindings);

  const open = useLayoutStore((s) => s.commandPaletteOpen);
  const setOpen = useLayoutStore((s) => s.setCommandPaletteOpen);
  const setRoute = useLayoutStore((s) => s.setRoute);
  const toggleAssistant = useLayoutStore((s) => s.toggleAssistant);
  const openSettings = useLayoutStore((s) => s.openSettings);
  const setNewProjectOpen = useLayoutStore((s) => s.setNewProjectOpen);
  const setChangesDrawerOpen = useLayoutStore((s) => s.setChangesDrawerOpen);

  const projects = useProjectStore((s) => s.projects);
  const tasks = useTaskStore((s) => s.tasks);

  const origin = useEditorOrigin();
  const openedFor = useMemo(() => open ? getEditorOrigin() : null, [open]);
  const mode = useGraphStore(s => s.canvasSync?.phase ?? 'legacy');
  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const graph = useGraphStore((s) => s.graph);
  const openTask = useGraphStore((s) => s.openTask);
  const clearActiveTask = useGraphStore((s) => s.clearActiveTask);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const selectNode = useGraphStore((s) => s.selectNode);
  const runAutoLayout = useGraphStore((s) => s.runAutoLayout);
  const undoCanvas = useGraphStore((s) => s.undoCanvas);
  const redoCanvas = useGraphStore((s) => s.redoCanvas);
  const undoCount = useGraphStore((s) => s.undoStack.length);
  const redoCount = useGraphStore((s) => s.redoStack.length);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const allItems = useMemo<PaletteItem[]>(() => {
    const cmdGroup = t('cmd.group.commands');
    const list: PaletteItem[] = [
      {
        id: 'act-new-task',
        group: cmdGroup,
        label: t('keybinding.newTask'),
        shortcut: formatCombo(getEffectiveCombo('newTask', keybindings)),
        icon: Plus,
        action: () => {
          clearActiveTask();
          setRoute({ kind: 'new_task', projectId: projects[0]?.id ?? null });
        },
      },
      {
        id: 'act-new-project',
        group: cmdGroup,
        label: t('sidebar.newProject'),
        icon: FolderPlus,
        action: () => setNewProjectOpen(true),
      },
      {
        id: 'act-assistant',
        group: cmdGroup,
        label: t('keybinding.toggleAssistant'),
        shortcut: formatCombo(getEffectiveCombo('toggleAssistant', keybindings)),
        icon: MessageSquare,
        action: () => toggleAssistant(),
      },
      {
        id: 'act-layout',
        group: cmdGroup,
        label: t('keybinding.autoLayout'),
        shortcut: formatCombo(getEffectiveCombo('autoLayout', keybindings)),
        icon: LayoutGrid,
        action: () => { if (editorCurrent(origin)) void runAutoLayout(true); },
      },
      {
        id: 'act-settings',
        group: cmdGroup,
        label: t('keybinding.openSettings'),
        shortcut: formatCombo(getEffectiveCombo('openSettings', keybindings)),
        icon: Settings,
        action: () => openSettings(),
      },
    ];

    if (activeTaskId && graph) {
      list.push({
        id: 'act-changes',
        group: cmdGroup,
        label: t('changes.title'),
        icon: FileDiff,
        action: () => setChangesDrawerOpen(true),
      });
      if (graph.status === 'running' || graph.status === 'paused' || graph.status === 'planning') {
        list.push({
          id: 'act-stop',
          group: cmdGroup,
          label: t('titlebar.stop'),
          icon: Square,
          action: () => { if (editorCurrent(origin)) void apiClient.stopGraph(activeTaskId); },
        });
      }
      if (undoCount > 0) {
        list.push({
          id: 'act-undo',
          group: cmdGroup,
          label: t('canvas.undo'),
          shortcut: 'Ctrl+Z',
          icon: Undo2,
          action: () =>
            void undoCanvas().catch((err) =>
              console.error('Undo failed:', err),
            ),
        });
      }
      if (redoCount > 0) {
        list.push({
          id: 'act-redo',
          group: cmdGroup,
          label: t('canvas.redo'),
          shortcut: 'Ctrl+Shift+Z',
          icon: Redo2,
          action: () =>
            void redoCanvas().catch((err) =>
              console.error('Redo failed:', err),
            ),
        });
      }
    }

    for (const p of projects) {
      list.push({
        id: `proj-${p.id}`,
        group: t('cmd.group.projects'),
        label: p.name,
        sublabel: p.repoPath,
        icon: FolderGit2,
        action: () => setRoute({ kind: 'project', projectId: p.id }),
      });
    }

    // Index ALL tasks so older tasks remain searchable via Command Palette
    for (const task of tasks) {
      list.push({
        id: `task-${task.id}`,
        group: t('cmd.group.tasks'),
        label: task.title,
        sublabel: `${task.nodeCount} · ${task.status}`,
        icon: Layers,
        action: () => {
          setRoute({ kind: 'task', taskId: task.id });
          void openTask(task.id);
        },
      });
    }

    for (const n of graph?.nodes ?? []) {
      list.push({
        id: `node-${n.id}`,
        group: t('cmd.group.nodes'),
        label: n.title,
        sublabel: `${n.type.toUpperCase()} · ${n.status}`,
        icon: Layers,
        action: () => {
          if (activeTaskId) {
            setRoute({ kind: 'task', taskId: activeTaskId });
            setForceCanvasTask(activeTaskId);
          }
          selectNode(n.id);
        },
      });
    }

    return mode !== 'legacy' && mode !== 'trusted' ? list.filter(i => i.id !== 'act-layout') : list;
  }, [
    mode, origin, activeTaskId,
    clearActiveTask,
    graph,
    keybindings,
    openSettings,
    openTask,
    projects,
    redoCanvas,
    redoCount,
    runAutoLayout,
    selectNode,
    setChangesDrawerOpen,
    setNewProjectOpen,
    setRoute,
    t,
    tasks,
    toggleAssistant,
    undoCanvas,
    undoCount,
  ]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return allItems.slice(0, 14);
    return allItems
      .filter(
        (item) =>
          item.label.toLowerCase().includes(q) ||
          (item.sublabel?.toLowerCase().includes(q) ?? false) ||
          item.group.toLowerCase().includes(q),
      )
      .slice(0, 16);
  }, [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const executeItem = (item: PaletteItem | undefined) => {
    if (!item) return;
    if ((['act-layout', 'act-stop', 'act-undo', 'act-redo'].includes(item.id) ||
         item.id.startsWith('node-')) && !editorCurrent(openedFor)) return;
    setOpen(false);
    setQuery('');
    item.action();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (filtered.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => (i + 1) % filtered.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => (i - 1 + filtered.length) % filtered.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      executeItem(filtered[activeIndex]);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={() => {
        setOpen(false);
        setQuery('');
      }}
      hideHeader
      maxWidthClass="max-w-[520px]"
    >
      <div className="flex items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
        <Search className="h-4 w-4 text-[var(--text-muted)]" />
        <input
          type="text"
          autoFocus
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={handleInputKeyDown}
          placeholder={t('cmd.placeholder')}
          className="w-full bg-transparent text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
        />
      </div>

      <div className="max-h-[360px] overflow-y-auto p-1.5">
        {filtered.length === 0 ? (
          <div className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
            {t('cmd.noResults')}
          </div>
        ) : (
          filtered.map((item, idx) => {
            const Icon = item.icon;
            const active = idx === activeIndex;
            return (
              <button
                key={item.id}
                ref={(el) => {
                  itemRefs.current[idx] = el;
                }}
                type="button"
                onMouseEnter={() => setActiveIndex(idx)}
                onClick={() => executeItem(item)}
                className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition ${
                  active ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <div className="flex min-w-0 items-center gap-2.5">
                  <Icon
                    className={`h-3.5 w-3.5 shrink-0 ${
                      active ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                    }`}
                  />
                  <div className="min-w-0">
                    <div className="truncate text-[12.5px] text-[var(--text-primary)]">
                      {item.label}
                    </div>
                    {item.sublabel && (
                      <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {item.sublabel}
                      </div>
                    )}
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  {item.shortcut && <Kbd>{item.shortcut}</Kbd>}
                  <span className="text-[10.5px] text-[var(--text-muted)]">{item.group}</span>
                </div>
              </button>
            );
          })
        )}
      </div>
    </Dialog>
  );
}
