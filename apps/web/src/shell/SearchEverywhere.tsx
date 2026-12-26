import { TaskCollectionFeedback } from '../features/tasks/TaskReadFeedback';
import { ProjectListFeedback } from '../features/projects/ProjectListFeedback';
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TaskSummary } from '@orkeva/shared';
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
import { isProtectedEditorKey, useEditorComposition } from '../components/ui/editor-composition';
import { consumeOwnedEscape } from '../components/ui/native-activation';
import { useComboboxResults } from '../components/ui/combobox-results';
import { ActionButton } from '../components/ui/ActionButton';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useProjectStore } from '../stores/projectStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import { sameTaskRecord, taskRecordKey } from '../stores/task-update-acknowledgement';
import { useI18n } from '../subsystems/i18n';
import { presentCommandMacro, type MacroPresentation } from '../subsystems/keybindings/macro-presentation';
import { isFilePickerShortcut } from '../subsystems/keybindings/file-picker-shortcut-definitions';
import {
  invokeShortcutCommand, useShortcutCommands, useUiCommandAvailability, type UiCommandRequest,
} from '../subsystems/keybindings/runtime';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';
import { filterSearchItems, hasCompleteSearchCollections, nodeSearchText, taskSearchText, type TaskSearchText, type SearchableItem } from './search-everywhere-search';

type SearchItem = SearchableItem & { id: string; icon: typeof Search; macroIdentity?: MacroPresentation; taskIdentity?: TaskSummary; taskText?: TaskSearchText } & (
  | { command: UiCommandRequest; action?: never }
  | { command?: never; action: () => void }
);

export { comboboxOptionId as searchOptionId } from '../components/ui/combobox-results';

export function SearchEverywhere() {
  const { t, locale } = useI18n();
  const shortcutCommands = useShortcutCommands();
  const savedMacros = useSettingsStore(s => s.settings?.keymap?.macros);

  const open = useLayoutStore((s) => s.searchEverywhereOpen);
  const setOpen = useLayoutStore((s) => s.setSearchEverywhereOpen);
  const setRoute = useLayoutStore((s) => s.setRoute);

  const projects = useProjectStore((s) => s.projects);
  const projectListStatus = useProjectStore(s => s.loadStatus);
  const tasks = useTaskStore((s) => s.tasks);
  const taskListStatus = useTaskStore(s => s.loadStatus);

  const activeTaskId = useGraphStore((s) => s.activeTaskId);
  const graph = useGraphStore((s) => s.graph);
  const activateTask = useGraphStore((s) => s.activateTask);
  const setForceCanvasTask = useGraphStore((s) => s.setForceCanvasTask);
  const selectNode = useGraphStore((s) => s.selectNode);
  const input = useRef<HTMLInputElement>(null);
  const layer = useRef<DialogLayer>(null);
  const activated = useRef(false);
  const composition = useEditorComposition();
  const [query, setQuery] = useState('');

  const allItems = useMemo<SearchItem[]>(() => {
    const cmdGroup = t('cmd.group.commands');
    const list: SearchItem[] = [
      { id: 'act-new-task', command: { id: 'newTask' },
        group: cmdGroup, label: t('keybinding.newTask'), icon: Plus },
      { id: 'act-new-project', command: { id: 'newProject' },
        group: cmdGroup, label: t('sidebar.newProject'), icon: FolderPlus },
      { id: 'act-assistant', command: { id: 'toggleAssistant' },
        group: cmdGroup, label: t('keybinding.toggleAssistant'), icon: MessageSquare },
      { id: 'act-layout', command: { id: 'autoLayout' },
        group: cmdGroup, label: t('keybinding.autoLayout'), icon: LayoutGrid },
      { id: 'act-settings', command: { id: 'openSettings' },
        group: cmdGroup, label: t('keybinding.openSettings'), icon: Settings },
      { id: 'act-changes', command: { id: 'showChanges' },
        group: cmdGroup, label: t('changes.title'), icon: FileDiff },
      { id: 'act-stop', command: { id: 'stopGraph' },
        group: cmdGroup, label: t('titlebar.stop'), icon: Square },
      { id: 'act-undo', command: { id: 'undoCanvas' },
        group: cmdGroup, label: t('canvas.undo'), icon: Undo2 },
      { id: 'act-redo', command: { id: 'redoCanvas' },
        group: cmdGroup, label: t('canvas.redo'), icon: Redo2 },
    ];

    const alreadyShown = new Set([
      'newTask', 'newProject', 'searchEverywhere', 'toggleAssistant', 'autoLayout', 'openSettings', 'showChanges',
      'stopGraph', 'undoCanvas', 'redoCanvas', 'deleteEdge', 'closeOverlay', 'shortcut.runMacro',
    ]);
    for (const command of shortcutCommands) {
      if (alreadyShown.has(command.id) || isFilePickerShortcut(command.id)) continue;
      list.push({ id: 'command-' + command.id, group: cmdGroup, label: command.title, sublabel: command.id,
        command: { id: command.id }, icon: Settings });
    }
    for (const macro of savedMacros ?? []) {
      const identity = presentCommandMacro(macro, t);
      list.push({ id: 'macro-' + macro.id, group: cmdGroup, label: identity.label, sublabel: identity.identity,
        macroIdentity: identity, stableId: identity.id, icon: WorkflowIcon, command: { id: 'shortcut.runMacro', args: { id: macro.id } } });
    }

    for (const p of projects) {
      list.push({
        id: `proj-${p.id}`,
        group: t('cmd.group.projects'),
        label: p.name,
        sublabel: p.repoPath,
        icon: FolderGit2,
        command: { id: 'newTask', args: { projectId: p.id } },
      });
    }

    // Index the complete collection; project labels and duplicate ordinals
    // stay stable across query filtering and name the same task incarnation.
    const taskTexts = taskSearchText(tasks, projects, projectListStatus, t);
    tasks.forEach((task, index) => {
      const taskText = taskTexts[index]!;
      list.push({
        id: `task-${taskRecordKey(task)}`,
        ...taskText,
        taskText,
        taskIdentity: task,
        icon: Layers,
        action: () => {
          setRoute({ kind: 'task', taskId: task.id });
          void activateTask(task);
        },
      });
    });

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
    activateTask,
    projects,
    projectListStatus,
    selectNode,
    setRoute,
    t,
    tasks,
  ]);

  const commandRequests = useMemo(() => allItems.flatMap(item => item.command ? [item.command] : []), [allItems]);
  const available = useUiCommandAvailability(commandRequests, open);
  const actionable = useMemo(() =>
    allItems.filter(item => !item.command || available.has(item.command)), [allItems, available]);
  const filtered = useMemo(() => filterSearchItems(actionable, query), [actionable, query]);

  const results = useComboboxResults(filtered, open, item => item.id);
  // Pin the currently presented option even if it was the implicit first
  // match. A later project/task receipt can insert a row ahead of it; Enter
  // must not switch targets merely because another collection completed.
  useLayoutEffect(() => {
    if (open && results.active) results.highlight(results.active);
  }, [open, query, results.activeOptionId]);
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
    if (item.taskIdentity) {
      const presented = item.taskIdentity;
      const current = useTaskStore.getState().tasks.find(task => sameTaskRecord(task, presented));
      // A click on a removed, replaced or newly moved/renamed task must not
      // activate a different target than the result just presented.
      if (!current || current.projectId !== presented.projectId || current.title !== presented.title) return;
    }
    const accept = () => {
      activated.current = true;
      layer.current?.handoffReturnFocus();
      close();
    };
    if (item.command) {
      void invokeShortcutCommand(item.command.id, { args: item.command.args, onAccepted: accept }).then(result => {
        if (result.status === 'failed') {
          useNotificationStore.getState().notify(result.error instanceof Error ? result.error.message : String(result.error), { kind: 'error' });
        }
      });
    } else {
      accept();
      item.action();
    }
  };
  // Escape belongs to this open search surface, including its Tab-reachable
  // read-retry controls. The input's composition owner still protects Escape
  // used to dismiss an IME candidate rather than this dialog.
  const handlePaletteKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !layer.current?.isTopmost() || event.defaultPrevented ||
        isProtectedEditorKey(event.nativeEvent, Boolean(input.current && composition.isActive(input.current))) ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    if (consumeOwnedEscape(event)) close();
  };
  const handleInputKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (!layer.current?.isTopmost() || event.defaultPrevented || composition.isProtected(event) ||
        event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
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
      <div className="flex min-h-0 max-h-[calc(100dvh-2rem-2px)] flex-col" onKeyDown={handlePaletteKeyDown}>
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
            className="w-full min-w-0 bg-transparent text-ui-13px text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none"
          />
        </div>

        <div className="shrink-0 empty:hidden">
          <ProjectListFeedback focusAfterRetry={() => input.current?.focus({ preventScroll: true })} />
          <TaskCollectionFeedback focusAfterRetry={() => input.current?.focus({ preventScroll: true })} />
        </div>
        <div ref={resultsScroll} className="min-h-0 max-h-[360px] overflow-y-auto overscroll-contain p-1.5">
          <div ref={results.listRef} id={results.listId} role="listbox" aria-label={locale === 'zh-CN' ? '搜索结果' : 'Search results'}>
            {filtered.map((item) => {
              const Icon = item.icon;
              const selected = item.id === results.active?.id;
              const option = results.optionId(item);
              const group = option + '-group';
              const details = option + '-details';
              const projectDetails = option + '-project';
              return (
                <ActionButton
                  key={item.id}
                  id={option}
                  role="option"
                  aria-selected={selected}
                  aria-label={item.label}
                  aria-describedby={[group, ...(item.taskText && !item.taskText.projectInName ? [projectDetails] : []),
                    ...(item.sublabel && !item.macroIdentity ? [details] : [])].join(' ')}
                  tabIndex={-1}
                  commandId={item.command?.args === undefined ? item.command?.id : undefined}
                  label={item.label}
                  variant="plain"
                  hintMode="always"
                  tooltip={false}
                  trailing={<span id={group} className="text-ui-10-5px text-[var(--text-muted)]">{item.group}</span>}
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
                      <div className={(item.macroIdentity ? 'break-words' : 'truncate') + ' text-ui-12-5px text-[var(--text-primary)]'}>
                        {item.taskText?.taskTitle ?? item.macroIdentity?.name ?? item.label}
                      </div>
                      {item.taskText ? (
                        <div className="whitespace-normal [overflow-wrap:anywhere] text-ui-11px text-[var(--text-muted)]">
                          <span id={projectDetails} data-search-task-project>{item.taskText.taskProjectLabel}</span>
                          <span aria-hidden="true"> · </span><span id={details}>{item.sublabel}</span>
                        </div>
                      ) : item.sublabel && (
                        <div id={details} className={(item.macroIdentity ? 'break-all whitespace-normal' : 'truncate') + ' text-ui-11px text-[var(--text-muted)]'}>
                          {item.sublabel}
                        </div>
                      )}
                    </div>
                  </div>
                </ActionButton>
              );
            })}
          </div>
          {!filtered.length && hasCompleteSearchCollections(projectListStatus, taskListStatus) && (
            <div role="status" className="py-10 text-center text-ui-12-5px text-[var(--text-muted)]">
              {t('cmd.noResults')}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
