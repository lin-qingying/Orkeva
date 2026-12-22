import { useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { Dialog, type DialogLayer } from '../components/ui/Dialog';
import { useEditorComposition } from '../components/ui/editor-composition';
import { consumeOwnedEscape } from '../components/ui/native-activation';
import { useComboboxResults } from '../components/ui/combobox-results';
import { ActionButton } from '../components/ui/ActionButton';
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

export { comboboxOptionId as searchOptionId } from '../components/ui/combobox-results';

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

  const input = useRef<HTMLInputElement>(null);
  const layer = useRef<DialogLayer>(null);
  const activated = useRef(false);
  const composition = useEditorComposition();
  const [query, setQuery] = useState('');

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

  const results = useComboboxResults(filtered, open, item => item.id);
  const resultsScroll = useRef<HTMLDivElement>(null);
  const activeOptionId = useRef<string | undefined>(undefined);
  activeOptionId.current = results.activeOptionId;

  // A resize can clip the existing active option even when the query and
  // active descendant haven't changed. Reveal it by scrolling only the list.
  useLayoutEffect(() => {
    const scroll = resultsScroll.current;
    if (!open || !scroll || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      const row = activeOptionId.current && scroll.ownerDocument.getElementById(activeOptionId.current);
      if (!row || !scroll.contains(row)) return;
      const view = scroll.getBoundingClientRect();
      const option = row.getBoundingClientRect();
      if (option.top < view.top) scroll.scrollTop += option.top - view.top;
      else if (option.bottom > view.bottom) scroll.scrollTop += option.bottom - view.bottom;
    });
    observer.observe(scroll);
    return () => observer.disconnect();
  }, [open]);

  useLayoutEffect(() => { activated.current = false; }, [open]);

  const close = () => {
    setOpen(false);
    setQuery('');
    results.reset();
  };
  const executeItem = (item: SearchItem | undefined) => {
    if (!item || !open || activated.current || !layer.current?.isTopmost()) return;
    activated.current = true;
    close();
    item.action();
  };
  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!layer.current?.isTopmost() || event.defaultPrevented || composition.isProtected(event) ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (event.key === 'Escape') {
      if (consumeOwnedEscape(event)) close();
      return;
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.stopPropagation();
      if (results.move(event.key === 'ArrowDown' ? 1 : -1)) event.preventDefault();
      return;
    }
    const enter = composition.plainEnterDecision(event);
    if (enter !== 'pass') {
      event.preventDefault();
      event.stopPropagation();
      if (enter === 'activate') executeItem(results.active);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      layerRef={layer}
      delegateEscape
      panelFocusTarget={input}
      hideHeader
      ariaLabel={t('keybinding.searchEverywhere')}
      maxWidthClass="max-w-[520px]"
    >
      {/* Fit inside the centered Dialog's 1rem gutters and two 1px border edges. */}
      <div className="flex min-h-0 max-h-[calc(100dvh-2rem-2px)] flex-col">
        <div className="flex shrink-0 items-center gap-2.5 border-b border-[var(--border-subtle)] px-4 py-3">
          <Search aria-hidden="true" className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
          <input
            ref={input}
            type="text"
            role="combobox"
            data-dialog-initial-focus
            aria-label={t('cmd.placeholder')}
            aria-autocomplete="list"
            aria-expanded={open}
            aria-controls={results.listId}
            aria-activedescendant={results.activeOptionId}
            value={query}
            onChange={(event) => { results.reset(); setQuery(event.target.value); }}
            onKeyDown={handleInputKeyDown}
            {...composition.bindings}
            placeholder={t('cmd.placeholder')}
            className="w-full min-w-0 bg-transparent text-[13px] text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
          />
        </div>

        <div ref={resultsScroll} className="min-h-0 max-h-[360px] overflow-y-auto overscroll-contain p-1.5">
          <div ref={results.listRef} id={results.listId} role="listbox" aria-label={locale === 'zh-CN' ? '搜索结果' : 'Search results'}>
            {filtered.map((item) => {
              const Icon = item.icon;
              const selected = item.id === results.active?.id;
              const option = results.optionId(item);
              const group = option + '-group';
              const details = option + '-details';
              return (
                <ActionButton
                  key={item.id}
                  id={option}
                  role="option"
                  aria-selected={selected}
                  aria-label={item.label}
                  aria-describedby={item.sublabel ? group + ' ' + details : group}
                  tabIndex={-1}
                  commandId={item.shortcutCommand}
                  label={item.label}
                  variant="plain"
                  hintMode="always"
                  tooltip={false}
                  trailing={<span id={group} className="text-[10.5px] text-[var(--text-muted)]">{item.group}</span>}
                  trailingClassName="flex shrink-0 items-center gap-2"
                  type="button"
                  onPointerMove={(event) => {
                    if (event.pointerType !== 'touch' && layer.current?.isTopmost()) results.highlight(item);
                  }}
                  onMouseDown={(event) => { if (event.button === 0) event.preventDefault(); }}
                  onClick={() => executeItem(item)}
                  className={`flex w-full cursor-pointer items-center justify-between gap-3 rounded-lg px-3 py-2 text-left transition ${
                    selected ? 'bg-[var(--bg-active)]' : 'hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <Icon aria-hidden="true"
                      className={`h-3.5 w-3.5 shrink-0 ${
                        selected ? 'text-[var(--text-primary)]' : 'text-[var(--text-muted)]'
                      }`}
                    />
                    <div className="min-w-0">
                      <div className="truncate text-[12.5px] text-[var(--text-primary)]">
                        {item.label}
                      </div>
                      {item.sublabel && (
                        <div id={details} className="truncate text-[11px] text-[var(--text-muted)]">
                          {item.sublabel}
                        </div>
                      )}
                    </div>
                  </div>
                </ActionButton>
              );
            })}
          </div>
          {!filtered.length && (
            <div role="status" className="py-10 text-center text-[12.5px] text-[var(--text-muted)]">
              {t('cmd.noResults')}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
