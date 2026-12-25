import { setAssistantViewOpen, toggleAssistantView } from '../features/chat/assistant-view';
import { useEffect } from 'react';
import { RUN_KEYMAP_MACRO_COMMAND_ID, type KeymapMacro } from '@orkeva/shared';
import { hasOpenDialogs, hasOpenPopovers, ownsDialogFocus } from '../components/ui/Dialog';
import { graphExecutionActions, runGraphExecution } from '../features/canvas/graph-execution-actions';
import { nodeDeleteActions } from '../features/canvas/node-delete-actions';
import { cutEdgeWithUndo } from '../features/canvas/cut-edge-with-undo';
import {
  DELETE_SELECTION_COMMAND_ID, isCurrentDeleteVisit, resolveDeleteSelection, type PendingNodeDelete,
} from '../features/canvas/delete-selection';
import { currentChangesAvailability } from '../features/changes/changes-availability';
import { apiClient } from '../services/api-client';
import { useGraphStore } from '../stores/graphStore';
import { useLayoutStore } from '../stores/layoutStore';
import { useSettingsStore } from '../stores/settingsStore';
import { useTaskStore } from '../stores/taskStore';
import type { TranslationKey } from '../subsystems/i18n';
import { attachBrowserShortcuts, shortcutFocusedElement, shortcutInputKind } from '../subsystems/keybindings/browser-host';
import { focusedReadingScrollAxes } from '../subsystems/keybindings/native-reading-scroll';
import { type CommandDefinition, type CommandUndoAction } from '../subsystems/keybindings/commands';
import { compileWhen, inheritShortcutContext } from '../subsystems/keybindings/context';
import { hasFilePickerNativeActivation } from '../subsystems/keybindings/file-picker-native-input';
import { FILE_PICKER_SCOPE, FILE_PICKER_SHORTCUT_DEFINITIONS, isFilePickerShortcut } from '../subsystems/keybindings/file-picker-shortcut-definitions';
import {
  canRunFilePickerShortcut, filePickerShortcutFrame, runFilePickerShortcut, subscribeFilePickerShortcutSessions,
} from '../subsystems/keybindings/file-picker-shortcuts';
import { resolveKeymap } from '../subsystems/keybindings/keymap';
import { KEYBINDING_DEFINITIONS } from '../subsystems/keybindings/registry';
import {
  currentShortcutWorkspace,
  currentShortcutMode,
  setShortcutInteractionMode,
  currentWorkbenchShortcutContext,
  installWorkbenchShortcutContext,
  invalidateShortcutPresentation,
  shortcutCommands,
  shortcutExtensionSnapshot,
  shortcutPlatform,
  shortcutPlatformPatches,
  subscribeShortcutExtensions,
  type WorkbenchShortcutContext,
} from '../subsystems/keybindings/runtime';
import { useNotificationStore } from '../subsystems/notifications/notificationStore';

type Translate = (key: TranslationKey, vars?: Record<string, string | number>) => string;
const layoutState = () => useLayoutStore.getState();
const graphState = () => useGraphStore.getState();
const settingsState = () => useSettingsStore.getState().settings;
const notify = (message: string, kind?: 'error' | 'info') =>
  useNotificationStore.getState().notify(message, kind ? { kind } : undefined);

function createContext(element: Element | null) {
  const layout = layoutState();
  const graph = graphState();
  const scopeHost = element?.closest('[data-shortcut-scope]')?.getAttribute('data-shortcut-scope');
  const isTask = layout.route.kind === 'task';
  const workspaceId = currentShortcutWorkspace();
  const dialog = hasOpenDialogs() || hasOpenPopovers();
  const changesDrawer = layout.changesDrawerOpen;
  const preview = Boolean(element?.closest('[data-canvas-read-only-preview]'));
  const { typing, protectedInput } = shortcutInputKind(element);
  const readingScrollAxes = focusedReadingScrollAxes(element);
  const extensions = shortcutExtensionSnapshot();
  const filePicker = filePickerShortcutFrame(element);
  const scopes = filePicker.active ? (filePicker.focusedSession !== undefined ? [FILE_PICKER_SCOPE] : [])
    : layout.settingsOpen ? ['settings', 'modal'] : [
    ...(dialog ? ['modal'] : []),
    ...(scopeHost ? [scopeHost] : []),
    ...(typing ? ['editor'] : []),
    ...(scopeHost || typing ? ['component'] : []),
    ...(isTask && !preview && (!scopeHost || scopeHost === 'canvas' || changesDrawer) ? ['canvas'] : []),
    ...(workspaceId ? ['workspace'] : []),
    'window', 'application', 'global',
  ];
  const range = element && 'selectionStart' in element && 'selectionEnd' in element
    ? { start: element.selectionStart, end: element.selectionEnd } : undefined;
  const textSelection = typing && !protectedInput &&
    (typeof range?.start === 'number' && typeof range.end === 'number' && range.start !== range.end ||
      element instanceof HTMLElement && element.isContentEditable && Boolean(element.ownerDocument.getSelection()?.isCollapsed === false));
  const values = inheritShortcutContext(extensions.values, {
    workspaceOpen: Boolean(workspaceId),
    taskOpen: isTask,
    canvasFocus: scopeHost === 'canvas' && !dialog && !preview,
    assistantFocus: scopeHost === 'assistant',
    editorFocus: typing && !protectedInput,
    editorReadonly: Boolean(element?.closest('[readonly],[aria-readonly="true"]')),
    editorHasSelection: textSelection,
    graphHasSelection: Boolean(graph.selectedEdgeId || graph.selectedNodeId),
    terminalFocus: scopeHost === 'terminal',
    suggestWidgetVisible: Boolean(element?.closest('[aria-expanded="true"][role="combobox"]')),
    settingsOpen: layout.settingsOpen,
    searchOpen: layout.searchEverywhereOpen,
    dialogOpen: dialog,
    changesDrawerOpen: changesDrawer,
    filePickerOpen: filePicker.active,
    filePickerFocus: filePicker.focusedSession !== undefined,
    commandMode: scopeHost ?? 'workbench',
    interactionMode: currentShortcutMode() ?? (typing ? 'insert' : 'normal'),
    platform: shortcutPlatform(),
  });
  const context: WorkbenchShortcutContext = {
    values, scopes: filePicker.active ? scopes : [...new Set([...extensions.scopes, ...scopes])],
    typing, preview, protectedInput, readingScrollAxes, filePickerSessionId: filePicker.focusedSession,
    filePickerNativeActivation: filePicker.focusedSession !== undefined && hasFilePickerNativeActivation(element),
    modal: dialog || changesDrawer, via: 'shortcut',
  };
  const targetKey = layout.route.kind === 'task' ? layout.route.taskId : layout.route.projectId;
  const settingsToggleAllowed = layout.settingsOpen && ownsDialogFocus('settings', element);
  return {
    context, extensions, workspaceId, filePickerActive: filePicker.active, settingsToggleAllowed,
    epoch: [targetKey, workspaceId, context.scopes.join(','), dialog, changesDrawer, filePicker.focusedSession,
      layout.searchEverywhereOpen, settingsToggleAllowed, readingScrollAxes, graph.selectedEdgeId, graph.selectedNodeId].join('|'),
  };
}

function macroFor(args: unknown): KeymapMacro | undefined {
  if (!args || typeof args !== 'object' || !('id' in args) || typeof args.id !== 'string') return undefined;
  return settingsState()?.keymap?.macros?.find(macro => macro.id === (args as { id: string }).id);
}
const commandCanUseCanvas = (ctx: WorkbenchShortcutContext) => ctx.values.taskOpen === true && (ctx.via === 'ui' || !ctx.preview && ctx.scopes.includes('canvas'));
const selectedDeleteTarget = (ctx: WorkbenchShortcutContext, args?: unknown) => {
  if (!commandCanUseCanvas(ctx) || (ctx.via === 'shortcut' &&
      (ctx.modal || ctx.typing || ctx.protectedInput || args !== undefined))) return null;
  const target = resolveDeleteSelection(layoutState().route, graphState(), args);
  return target?.kind === 'node' && nodeDeleteActions.isPending(target) ? null : target;
};

export function useWorkbenchShortcuts(t: Translate, locale: string, pendingDelete: (value: PendingNodeDelete | null) => void) {
  const tapTimeoutMs = useSettingsStore(s => s.settings?.keybindingTapIntervalMs ?? 400);
  useEffect(() => {
    const owner = Symbol('workbench shortcuts');
    const macroUndoStack: CommandUndoAction[][] = [];
    const settle = (error: unknown) => notify(error instanceof Error ? error.message : String(error), 'error');
    const defs = new Map<string, { title: string; category: string }>(KEYBINDING_DEFINITIONS
      .map(def => [def.id, { title: t(def.labelKey), category: def.scope }]));
    const add = (id: string, definition: Omit<CommandDefinition<WorkbenchShortcutContext>, 'id' | 'title' | 'category'>, label?: string) => {
      const meta = defs.get(id);
      shortcutCommands.register({ id, title: label ?? meta?.title ?? id, category: meta?.category ?? 'global', ...definition }, owner);
    };
    for (const { id } of FILE_PICKER_SHORTCUT_DEFINITIONS) {
      add(id, {
        isEnabled: ctx => canRunFilePickerShortcut(ctx.filePickerSessionId, id),
        execute: ctx => runFilePickerShortcut(ctx.filePickerSessionId, id),
      });
    }
    add('searchEverywhere', { execute: () => layoutState().setSearchEverywhereOpen(!layoutState().searchEverywhereOpen) });
    add('toggleSidebar', {
      recordable: true,
      execute: () => { const before = layoutState().sidebarOpen; layoutState().toggleSidebar(); return before; },
      undo: (_context, _args, before) => { if (layoutState().sidebarOpen !== before) layoutState().toggleSidebar(); },
    });
    add('toggleAssistant', {
      recordable: true, isEnabled: ctx => ctx.values.taskOpen === true,
      execute: toggleAssistantView,
      undo: (_context, _args, before) => { if (typeof before === 'boolean') setAssistantViewOpen(before); },
    });
    add('newTask', {
      execute: (_ctx, args) => {
        const projectId = args && typeof args === 'object' && 'projectId' in args && typeof args.projectId === 'string' ? args.projectId : null;
        graphState().clearActiveTask();
        layoutState().setRoute({ kind: 'new_task', projectId });
      },
    });
    add('openSettings', {
      execute: () => layoutState().settingsOpen ? layoutState().closeSettings() : layoutState().openSettings(),
    });
    add('newProject', { execute: () => layoutState().setNewProjectOpen(true) }, t('sidebar.newProject'));
    add('showChanges', {
      isEnabled: () => currentChangesAvailability().enabled,
      execute: () => layoutState().setChangesDrawerOpen(true),
    }, t('changes.title'));
    for (const [action, label] of [
      ['run', locale === 'zh-CN' ? '运行画布' : 'Run graph'], ['pause', t('titlebar.pause')],
      ['resume', t('titlebar.resume')], ['stop', t('titlebar.stop')],
    ] as const) {
      const expected = (args: unknown) => args && typeof args === 'object' && 'visitKey' in args && typeof args.visitKey === 'string' ? args.visitKey : undefined;
      add(action + 'Graph', {
        isEnabled: (_ctx, args) => (args === undefined || !!expected(args)) && graphExecutionActions.canRun(action, expected(args)),
        execute: (_ctx, args) => runGraphExecution(action, locale === 'zh-CN', expected(args)),
      }, label);
    }
    add('autoLayout', {
      isEnabled: ctx => commandCanUseCanvas(ctx) && graphState().canRunExplicitAutoLayout(),
      execute: () => graphState().runExplicitAutoLayout(),
    });
    add(DELETE_SELECTION_COMMAND_ID, {
      isEnabled: (ctx, args) => selectedDeleteTarget(ctx, args) !== null,
      execute: async (ctx, args) => {
        const target = selectedDeleteTarget(ctx, args);
        if (!target) return;
        if (target.kind === 'node') {
          pendingDelete(target);
          return;
        }
        await cutEdgeWithUndo(target.taskId, target.edge.id, target.edge, t('canvas.cutEdge'), locale === 'zh-CN');
        const current = graphState();
        if (isCurrentDeleteVisit(layoutState().route, current, target) && current.selectedEdgeId === target.edge.id) {
          current.selectEdge(null);
        }
        notify(t('canvas.edgeDisconnected'));
      },
    });
    add('closeOverlay', {
      isEnabled: () => {
        const layout = layoutState();
        const graph = graphState();
        return !hasOpenDialogs() && !hasOpenPopovers() && Boolean(layout.changesDrawerOpen ||
          graph.selectedNodeId || graph.selectedEdgeId || (!layout.assistantDocked && layout.assistantOpen));
      },
      execute: () => {
        const layout = layoutState();
        if (layout.changesDrawerOpen) { layout.setChangesDrawerOpen(false); return; }
        graphState().selectNode(null);
        graphState().selectEdge(null);
        if (!layout.assistantDocked && layout.assistantOpen) setAssistantViewOpen(false);
      },
    });
    add('undoCanvas', {
      isEnabled: ctx => commandCanUseCanvas(ctx) && graphState().canMoveCanvasHistory('undo'),
      execute: async () => {
        const label = await graphState().undoCanvas();
        if (label) notify(t('canvas.undone', { label }), 'info');
      },
    });
    add('redoCanvas', {
      isEnabled: ctx => commandCanUseCanvas(ctx) && graphState().canMoveCanvasHistory('redo'),
      execute: async () => {
        const label = await graphState().redoCanvas();
        if (label) notify(t('canvas.redone', { label }), 'info');
      },
    });
    add(RUN_KEYMAP_MACRO_COMMAND_ID, {
      isEnabled: (_ctx, args) => Boolean(macroFor(args)),
      execute: async (ctx, args, signal) => {
        const macro = macroFor(args);
        if (!macro) throw new Error('Shortcut macro is no longer available');
        const result = await shortcutCommands.dispatchMacro(macro.steps, ctx, {
          signal, getContext: () => ({ ...currentWorkbenchShortcutContext(), via: ctx.via }),
          testWhen: (when, current) => compileWhen(when).test(current.values),
          undo: { begin: () => {
            const actions: CommandUndoAction[] = [];
            return { add: action => { actions.unshift(action); }, close: () => {
              if (actions.length) {
                macroUndoStack.push(actions);
                if (macroUndoStack.length > 20) macroUndoStack.shift();
              }
            } };
          } },
        });
        if (result.status === 'failed' && result.result?.status === 'failed') throw result.result.error;
        if (result.status !== 'completed' && result.status !== 'cancelled') {
          throw new Error(locale === 'zh-CN' ? '宏已停止：命令不可用' : 'Macro stopped: command unavailable');
        }
        return result;
      },
    }, locale === 'zh-CN' ? '运行快捷键宏' : 'Run shortcut macro');
    add('shortcut.setMode', {
      execute: (_ctx, args) => {
        const mode = args && typeof args === 'object' && 'mode' in args ? args.mode : undefined;
        if (mode !== undefined && typeof mode !== 'string') throw new Error('Invalid shortcut interaction mode');
        setShortcutInteractionMode(mode);
      },
    }, locale === 'zh-CN' ? '切换快捷键模式' : 'Set shortcut interaction mode');
    add('shortcut.undoMacro', {
      isEnabled: () => macroUndoStack.length > 0,
      execute: async () => {
        for (const action of macroUndoStack.pop() ?? []) await action();
      },
    }, locale === 'zh-CN' ? '撤销快捷键宏' : 'Undo shortcut macro');

    const platform = shortcutPlatform();
    const platformPatches = shortcutPlatformPatches(platform);
    let previousKeymap: NonNullable<ReturnType<typeof settingsState>>['keymap'] | undefined;
    let previousLegacy: NonNullable<ReturnType<typeof settingsState>>['keybindings'] | undefined;
    let previousWorkspace: string | undefined;
    let previousExtensions: ReturnType<typeof shortcutExtensionSnapshot> | undefined;
    let bindings: ReturnType<typeof resolveKeymap> = [];
    let pickerBindings: typeof bindings = [];
    let settingsBindings: typeof bindings = [];
    let settingsWithToggle: typeof bindings = [];
    const snapshot = (element: Element | null) => {
        const { context, extensions, workspaceId, epoch, filePickerActive, settingsToggleAllowed } = createContext(element);
        const settings = settingsState();
        if (settings?.keymap !== previousKeymap || settings?.keybindings !== previousLegacy ||
            workspaceId !== previousWorkspace || extensions !== previousExtensions) {
          previousKeymap = settings?.keymap;
          previousLegacy = settings?.keybindings;
          previousWorkspace = workspaceId;
          previousExtensions = extensions;
          bindings = resolveKeymap({
            settings: settings?.keymap, legacy: settings?.keybindings, workspaceId, platform, platformPatches,
            pluginPatches: extensions.pluginPatches, temporaryPatches: extensions.temporaryPatches,
          });
          // User or extension bindings for other commands must not borrow the
          // exclusive picker scope. Its only actions belong to the owned picker.
          pickerBindings = bindings.filter(binding => isFilePickerShortcut(binding.commandId));
          settingsBindings = bindings.filter(binding => binding.commandId !== 'openSettings');
          // Move only the existing, editable toggle into its own modal.
          // A child dialog/menu never borrows it or any other global command.
          settingsWithToggle = [
            ...settingsBindings,
            ...bindings.filter(binding => binding.commandId === 'openSettings' &&
              ['global', 'application', 'window', 'settings'].includes(binding.scope))
              .map(binding => ({ ...binding, scope: 'settings' })),
          ];
        }
        return { epoch, context, catalog: bindings, bindings: filePickerActive ? pickerBindings : context.values.settingsOpen
          ? settingsToggleAllowed ? settingsWithToggle : settingsBindings
          : bindings };
    };
    const focused = () => shortcutFocusedElement(undefined, document);
    const uninstallContext = installWorkbenchShortcutContext(
      () => createContext(focused()).context,
      () => snapshot(focused()),
    );
    const uninstallInput = attachBrowserShortcuts({
      win: window,
      platform: platform === 'mac' ? 'mac' : 'other',
      tapTimeoutMs,
      snapshot,
      isEnabled: (binding, context) => shortcutCommands.isEnabled(binding.commandId, context, binding.args),
      execute: (binding, context) => {
        void shortcutCommands.dispatch(binding.commandId, context, { args: binding.args }).then(result => {
          if (result.status === 'failed') settle(result.error);
        });
      },
      onResetNeeded: reset => {
        const stop = [
          subscribeShortcutExtensions(reset),
          subscribeFilePickerShortcutSessions(() => { reset(); invalidateShortcutPresentation(); }),
          shortcutCommands.subscribe(reset),
          graphExecutionActions.subscribe(reset),
          nodeDeleteActions.subscribe(reset),
          useLayoutStore.subscribe((state, previous) => {
            if (state.route !== previous.route || state.settingsOpen !== previous.settingsOpen ||
              state.searchEverywhereOpen !== previous.searchEverywhereOpen || state.changesDrawerOpen !== previous.changesDrawerOpen) reset();
          }),
          useGraphStore.subscribe((state, previous) => {
            if (state.selectedEdgeId !== previous.selectedEdgeId || state.selectedNodeId !== previous.selectedNodeId) reset();
          }),
          useTaskStore.subscribe((state, previous) => {
            const route = layoutState().route;
            if (route.kind !== 'task') return;
            if (state.tasks.find(task => task.id === route.taskId)?.projectId !==
              previous.tasks.find(task => task.id === route.taskId)?.projectId) reset();
          }),
          useSettingsStore.subscribe((state, previous) => {
            if (state.settings?.keymap !== previous.settings?.keymap || state.settings?.keybindings !== previous.settings?.keybindings) reset();
          }),
        ];
        return () => { for (const dispose of stop) dispose(); };
      },
    });
    return () => {
      uninstallInput();
      uninstallContext();
      shortcutCommands.removeOwner(owner);
    };
  }, [t, locale, pendingDelete, tapTimeoutMs]);
}
