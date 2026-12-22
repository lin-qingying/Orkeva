import { useEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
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
  Workflow as WorkflowIcon,
} from 'lucide-react';
import { Dialog } from '../components/ui/Dialog';
import { ShortcutAffordance } from '../components/ui/ShortcutHint';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { useI18n } from '../subsystems/i18n';
import { isFilePickerShortcut } from '../subsystems/keybindings/file-picker-shortcut-definitions';
import { invokeShortcutCommand, useShortcutCommands } from '../subsystems/keybindings/runtime';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';
import { filterSearchItems, nodeSearchText, type SearchableItem } from './search-everywhere-search';

interface SearchItem extends SearchableItem {
  id: string;
  shortcutCommand?: string;
  icon: typeof Search;
  action: () => void;
}

export function SearchEverywhere() {
  const { t, locale } = useI18n();
  const shortcutCommands = useShortcutCommands();
  const savedMacros = useSettingsStore(s => s.settings?.keymap?.macros);

  const open = useLayoutStore((s) => s.searchEverywhereOpen);
  const setOpen = useLayoutStore((s) => s.setSearchEverywhereOpen);
  const setRoute = useLayoutStore((s) => s.setRoute);

  const projects = useProjectStore((s) => s.projects);
  const tasks = useTaskStore((s) => s.tasks);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const graph = useGraphStore((s) => s.graph);
  const openTask = useGraphStore((s) => s.openTask);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const selectNode = useGraphStore((s) => s.selectNode);
  const undoCount = useGraphStore((s) => s.undoStack.length);
  const redoCount = useGraphStore((s) => s.redoStack.length);

  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const itemRefs = useRef<Array<HTMLButtonElement | null>>([]);

  const allItems = useMemo<SearchItem[]>(() => {
    const cmdGroup = t('cmd.group.commands');
    const dispatch = (id: string, args?: unknown) => {
      void invokeShortcutCommand(id, { args }).then(result => {
        if (result.status === 'failed') {
          useNotificationStore.getState().notify(result.error instanceof Error ? result.error.message : String(result.error), { kind: 'error' });
        }
      });
    };
    const list: SearchItem[] = [
      {
        id: 'act-new-task',
        group: cmdGroup,
        label: t('keybinding.newTask'),
        shortcutCommand: 'newTask',
        icon: Plus,
        action: () => dispatch('newTask'),
      },
      {
        id: 'act-new-project',
        group: cmdGroup,
        label: t('sidebar.newProject'),
        shortcutCommand: 'newProject',
        icon: FolderPlus,
        action: () => dispatch('newProject'),
      },
      {
        id: 'act-assistant',
        group: cmdGroup,
        label: t('keybinding.toggleAssistant'),
        shortcutCommand: 'toggleAssistant',
        icon: MessageSquare,
        action: () => dispatch('toggleAssistant'),
      },
      {
        id: 'act-layout',
        group: cmdGroup,
        label: t('keybinding.autoLayout'),
        shortcutCommand: 'autoLayout',
        icon: LayoutGrid,
        action: () => dispatch('autoLayout'),
      },
      {
        id: 'act-settings',
        group: cmdGroup,
        label: t('keybinding.openSettings'),
        shortcutCommand: 'openSettings',
        icon: Settings,
        action: () => dispatch('openSettings'),
      },
    ];

    if (activeTaskId && graph) {
      list.push({
        id: 'act-changes',
        group: cmdGroup,
        label: t('changes.title'),
        shortcutCommand: 'showChanges',
        icon: FileDiff,
        action: () => dispatch('showChanges'),
      });
      if (graph.status === 'running' || graph.status === 'paused' || graph.status === 'planning') {
        list.push({
          id: 'act-stop',
          group: cmdGroup,
          label: t('titlebar.stop'),
          shortcutCommand: 'stopGraph',
          icon: Square,
          action: () => dispatch('stopGraph'),
        });
      }
      if (undoCount > 0) {
        list.push({
          id: 'act-undo',
          group: cmdGroup,
          label: t('canvas.undo'),
          shortcutCommand: 'undoCanvas',
          icon: Undo2,
          action: () => dispatch('undoCanvas'),
        });
      }
      if (redoCount > 0) {
        list.push({
          id: 'act-redo',
          group: cmdGroup,
          label: t('canvas.redo'),
          shortcutCommand: 'redoCanvas',
          icon: Redo2,
          action: () => dispatch('redoCanvas'),
        });
      }
    }

    const alreadyShown = new Set([
      'newTask', 'newProject', 'searchEverywhere', 'toggleAssistant', 'autoLayout', 'openSettings', 'showChanges',
      'stopGraph', 'undoCanvas', 'redoCanvas', 'deleteEdge', 'closeOverlay', 'shortcut.runMacro',
    ]);
    for (const command of shortcutCommands) {
      if (alreadyShown.has(command.id) || isFilePickerShortcut(command.id)) continue;
      list.push({ id: 'command-' + command.id, group: cmdGroup, label: command.title, sublabel: command.id,
        shortcutCommand: command.id,
        icon: Settings, action: () => dispatch(command.id) });
    }
    for (const macro of savedMacros ?? []) {
      list.push({ id: 'macro-' + macro.id, group: cmdGroup, label: macro.name, icon: WorkflowIcon,
        action: () => dispatch('shortcut.runMacro', { id: macro.id }) });
    }

    for (const p of projects) {
      list.push({
        id: `proj-${p.id}`,
        group: t('cmd.group.projects'),
        label: p.name,
        sublabel: p.repoPath,
        icon: FolderGit2,
        action: () => dispatch('newTask', { projectId: p.id }),
      });
    }

    // Index ALL tasks so older tasks remain searchable via Search Everywhere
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
        ...nodeSearchText(n, locale),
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

    return list;
  }, [
    activeTaskId,
    shortcutCommands,
    savedMacros,
    graph,
    locale,
    openTask,
    projects,
    redoCount,
    selectNode,
    setRoute,
    t,
    tasks,
    undoCount,
  ]);

  const filtered = useMemo(() => filterSearchItems(allItems, query), [allItems, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query, open]);

  useEffect(() => {
    itemRefs.current[activeIndex]?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const executeItem = (item: SearchItem | undefined) => {
    if (!item) return;
    setOpen(false);
    setQuery('');
    item.action();
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing || e.keyCode === 229 || filtered.length === 0) return;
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
            const render = (triggerProps?: ComponentProps<'button'>, hint?: ReactNode) => (
              <button
                key={item.id}
                {...triggerProps}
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
                  {hint}
                  <span className="text-[10.5px] text-[var(--text-muted)]">{item.group}</span>
                </div>
              </button>
            );
            return item.shortcutCommand ? (
              <ShortcutAffordance key={item.id} commandId={item.shortcutCommand}
                label={item.label} mode="always" tooltip={false}>
                {({ triggerProps, hint }) => render(triggerProps, hint)}
              </ShortcutAffordance>
            ) : render();
          })
        )}
      </div>
    </Dialog>
  );
}
