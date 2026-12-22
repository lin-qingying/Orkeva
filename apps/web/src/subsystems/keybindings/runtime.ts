import { useMemo, useSyncExternalStore } from 'react';
import type { KeymapPatch } from '@orkeva/shared';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useSettingsStore } from '../../stores/settingsStore';
import { useTaskStore } from '../../stores/taskStore';
import { CommandRegistry, type CommandDefinition, type CommandDispatchOptions } from './commands';
import { inheritShortcutContext, type ShortcutValues } from './context';
import { resolveKeymap, type EffectiveKeybinding } from './keymap';
import { configuredShortcutIndex, shortcutPresentationIndex, type ShortcutPresentation, type ShortcutPresentationFrame } from './shortcut-presentation';
import { isShortcutCaptureActive, isWorkbenchShortcutInputSuspended, subscribeShortcutInputBoundary } from './recording';
import { isMacPlatform, KEYBINDING_DEFINITIONS } from './registry';

export interface WorkbenchShortcutContext {
  values: ShortcutValues;
  scopes: readonly string[];
  typing: boolean;
  modal: boolean;
  preview: boolean;
  protectedInput: boolean;
  via: 'shortcut' | 'ui';
  filePickerSessionId?: number;
  filePickerNativeActivation?: boolean;
}
export const shortcutCommands = new CommandRegistry<WorkbenchShortcutContext>();
const emptyContext: WorkbenchShortcutContext = {
  values: {}, scopes: ['global'], typing: false, modal: false, preview: false, protectedInput: false, via: 'ui',
};
let captureContext: () => WorkbenchShortcutContext = () => emptyContext;

let capturePresentationFrame: (() => ShortcutPresentationFrame) | undefined;
export function installWorkbenchShortcutContext(provider: () => WorkbenchShortcutContext,
  presentationFrame?: () => ShortcutPresentationFrame): () => void {
  captureContext = provider;
  capturePresentationFrame = presentationFrame;
  invalidateShortcutPresentation();
  return () => {
    if (captureContext !== provider) return;
    captureContext = () => emptyContext;
    capturePresentationFrame = undefined;
    invalidateShortcutPresentation();
  };
}
export function currentWorkbenchShortcutContext(): WorkbenchShortcutContext {
  return captureContext();
}
export function invokeShortcutCommand(id: string, options?: CommandDispatchOptions) {
  return shortcutCommands.dispatch(id, { ...captureContext(), via: 'ui' }, options);
}

type CommandMeta = { id: string; title: string; category?: string; description?: string };
const fallbackCommands: readonly CommandMeta[] = KEYBINDING_DEFINITIONS.map(entry => ({
  id: entry.id, title: entry.labelKey, category: entry.scope,
}));
let commands = fallbackCommands;
shortcutCommands.subscribe(() => {
  const all = new Map(fallbackCommands.map(command => [command.id, command]));
  for (const { id, title, category, description } of shortcutCommands.list()) {
    all.set(id, { id, title, category, description });
  }
  commands = [...all.values()];
});
export function useShortcutCommands(): readonly CommandMeta[] {
  return useSyncExternalStore(
    listener => shortcutCommands.subscribe(listener),
    () => commands,
    () => fallbackCommands,
  );
}

type Extension = {
  id: string;
  commands?: readonly CommandDefinition<WorkbenchShortcutContext>[];
  bindings?: readonly KeymapPatch[];
  temporary?: readonly KeymapPatch[];
  context?: ShortcutValues;
  scope?: string;
};
const extensions = new Map<string, Extension>();
const extensionListeners = new Set<() => void>();
let extensionRevision = 0;
let interactionMode: string | undefined;

export function currentShortcutMode(): string | undefined {
  return interactionMode;
}

/** Temporary host-defined mode; never serialized or tied to the name of a preset. */
export function setShortcutInteractionMode(mode?: string): void {
  if (mode !== undefined && !/^[a-z][a-z0-9._-]{0,63}$/i.test(mode)) throw new Error('Invalid shortcut interaction mode');
  if (interactionMode !== mode) {
    interactionMode = mode;
    signalExtensionChange();
  }
}

function signalExtensionChange() {
  extensionRevision++;
  for (const listener of extensionListeners) listener();
}

export function subscribeShortcutExtensions(listener: () => void): () => void {
  extensionListeners.add(listener);
  return () => { extensionListeners.delete(listener); };
}

/** Trusted app/UI extensions only; never execute code from a keymap import. */
export function registerShortcutExtension(extension: Extension) {
  if (!/^[\w.-]{1,64}$/.test(extension.id) || extensions.has(extension.id)) {
    throw new Error('Invalid or duplicate shortcut extension ID');
  }
  const owner = Symbol(extension.id);
  try {
    for (const command of extension.commands ?? []) {
      if (!command.id.startsWith(extension.id + '.')) throw new Error('Extension command IDs must be namespaced');
      shortcutCommands.register(command, owner);
    }
  } catch (error) {
    shortcutCommands.removeOwner(owner);
    throw error;
  }
  let entry = { ...extension };
  extensions.set(extension.id, entry);
  signalExtensionChange();
  return {
    updateContext(context: ShortcutValues, scope = entry.scope) {
      if (extensions.get(extension.id) !== entry) return;
      entry = { ...entry, context, scope };
      extensions.set(extension.id, entry);
      signalExtensionChange();
    },
    dispose() {
      if (extensions.get(extension.id) !== entry) return;
      extensions.delete(extension.id);
      shortcutCommands.removeOwner(owner);
      signalExtensionChange();
    },
  };
}

let cachedExtension: { revision: number; snapshot: { values: ShortcutValues; scopes: string[]; pluginPatches: KeymapPatch[]; temporaryPatches: KeymapPatch[] } } | undefined;

export function shortcutExtensionSnapshot() {
  if (cachedExtension?.revision === extensionRevision) return cachedExtension.snapshot;
  const entries = [...extensions.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const snapshot = {
    values: inheritShortcutContext(...entries.map(entry => entry.context ?? {})),
    scopes: entries.flatMap(entry => entry.scope ? [entry.scope] : []),
    pluginPatches: entries.flatMap(entry => entry.bindings ?? []),
    temporaryPatches: entries.flatMap(entry => entry.temporary ?? []),
  };
  cachedExtension = { revision: extensionRevision, snapshot };
  return snapshot;
}

export function useShortcutExtensions() {
  const revision = useSyncExternalStore(subscribeShortcutExtensions, () => extensionRevision, () => 0);
  return useMemo(shortcutExtensionSnapshot, [revision]);
}

export function shortcutPlatform(): 'mac' | 'windows' | 'linux' {
  if (isMacPlatform()) return 'mac';
  return typeof navigator !== 'undefined' && /win/i.test(navigator.platform) ? 'windows' : 'linux';
}

export function shortcutPlatformPatches(platform = shortcutPlatform()): readonly KeymapPatch[] {
  return [
    { op: 'bind', binding: { id: 'deleteEdge.backward', commandId: 'deleteEdge', combo: 'Backspace', scope: 'canvas' } },
    ...(platform === 'mac' ? [] : [{
      op: 'bind' as const,
      binding: { id: 'redoCanvas.alternate', commandId: 'redoCanvas', combo: 'Mod+Y', scope: 'canvas' },
    }]),
  ];
}

export function currentShortcutWorkspace(): string | undefined {
  const { route } = useLayoutStore.getState();
  if (route.kind === 'new_task') return route.projectId ?? undefined;
  const active = useGraphStore.getState().activeTask;
  return (active?.id === route.taskId ? active : useTaskStore.getState().tasks.find(task => task.id === route.taskId))?.projectId ?? undefined;
}

export function useEffectiveShortcutBindings() {
  const settings = useSettingsStore(s => s.settings);
  const route = useLayoutStore(s => s.route);
  const active = useGraphStore(s => s.activeTask);
  const tasks = useTaskStore(s => s.tasks);
  const revision = useSyncExternalStore(subscribeShortcutExtensions, () => extensionRevision, () => 0);
  return useMemo(() => {
    const workspaceId = route.kind === 'new_task' ? route.projectId ?? undefined :
      (active?.id === route.taskId ? active : tasks.find(task => task.id === route.taskId))?.projectId ?? undefined;
    const { pluginPatches, temporaryPatches } = shortcutExtensionSnapshot();
    return resolveKeymap({
      settings: settings?.keymap, legacy: settings?.keybindings, workspaceId,
      platform: shortcutPlatform(), platformPatches: shortcutPlatformPatches(), pluginPatches, temporaryPatches,
    });
  }, [settings?.keymap, settings?.keybindings, route, active, tasks, revision]);
}

/** The primary alternative is shared by chips and hover labels. */
export function preferredShortcutBindings(bindings: readonly EffectiveKeybinding[], scope?: string) {
  const values = new Map<string, EffectiveKeybinding>();
  for (const binding of [...bindings].sort((a, b) => Number(b.id === b.commandId) - Number(a.id === a.commandId) || b.sourceRank - a.sourceRank)) {
    if (binding.combo && (!scope || binding.scope === scope) && !values.has(binding.commandId)) {
      values.set(binding.commandId, binding);
    }
  }
  return values;
}

export function useEffectiveShortcutCombos(scope?: string) {
  const bindings = useEffectiveShortcutBindings();
  return useMemo(() => new Map([...preferredShortcutBindings(bindings, scope)]
    .map(([id, binding]) => [id, binding.combo])), [bindings, scope]);
}


const emptyIndex: ShortcutPresentation['active'] = new Map();
const emptyPresentation: ShortcutPresentation = { configured: emptyIndex, active: emptyIndex, discovery: emptyIndex, ranked: [] };
let displaySnapshot = emptyPresentation;
let lastWorkbenchIndex = emptyIndex;
let displayQueued = false;
const presentationListeners = new Set<() => void>();

function sameDisplayIndex(a: ShortcutPresentation['active'], b: ShortcutPresentation['active']) {
  if (a === b) return true;
  if (a.size !== b.size) return false;
  for (const [id, bindings] of a) {
    const old = b.get(id);
    if (!old || old.length !== bindings.length || bindings.some((binding, i) => binding !== old[i])) return false;
  }
  return true;
}

/** One coalesced projection per changed frame, never a keymap scan per rendered command. */
export function invalidateShortcutPresentation() {
  if (displayQueued) return;
  displayQueued = true;
  queueMicrotask(() => {
    displayQueued = false;
    if (!presentationListeners.size) return;
    const frame = capturePresentationFrame?.();
    let next = emptyPresentation;
    if (frame) {
      const protectedFrame = isShortcutCaptureActive() || isWorkbenchShortcutInputSuspended() || document.hidden;
      const activeFrame = protectedFrame ? { ...frame, bindings: [], catalog: frame.catalog ?? frame.bindings } : frame;
      const searching = frame.context.values.searchOpen === true;
      next = shortcutPresentationIndex(activeFrame, (binding, context) =>
        shortcutCommands.isEnabled(binding.commandId, context, binding.args), searching ? lastWorkbenchIndex : undefined);
      if (!searching && !frame.context.protectedInput && !protectedFrame) {
        lastWorkbenchIndex = sameDisplayIndex(next.active, lastWorkbenchIndex) ? lastWorkbenchIndex : next.active;
      }
    }
    if (sameDisplayIndex(next.active, displaySnapshot.active) &&
        sameDisplayIndex(next.discovery, displaySnapshot.discovery) &&
        next.configured === displaySnapshot.configured &&
        next.ranked.length === displaySnapshot.ranked.length &&
        next.ranked.every((binding, i) => binding === displaySnapshot.ranked[i])) return;
    displaySnapshot = next;
    for (const listener of presentationListeners) listener();
  });
}
let detachPresentation: (() => void) | undefined;
function subscribeShortcutPresentation(listener: () => void) {
  presentationListeners.add(listener);
  if (presentationListeners.size === 1 && typeof document !== 'undefined') {
    const refresh = invalidateShortcutPresentation;
    const stops = [
      useLayoutStore.subscribe(refresh), useGraphStore.subscribe(refresh),
      useSettingsStore.subscribe(refresh), useTaskStore.subscribe(refresh),
      shortcutCommands.subscribe(refresh), subscribeShortcutExtensions(refresh),
      subscribeShortcutInputBoundary(refresh),
    ];
    const events = ['focusin', 'focusout', 'selectionchange', 'input'] as const;
    // A trusted input event can checkpoint microtasks between DOM listeners.
    // Wait until React's delegated handler has committed the controlled value
    // before allowing a synchronous external-store refresh to render it again.
    let pendingFrame: number | undefined;
    const refreshAfterDispatch = () => {
      if (pendingFrame !== undefined) return;
      pendingFrame = window.requestAnimationFrame(() => {
        pendingFrame = undefined;
        refresh();
      });
    };
    for (const type of events) document.addEventListener(type, refreshAfterDispatch);
    document.addEventListener('visibilitychange', refresh);
    detachPresentation = () => {
      for (const stop of stops) stop();
      for (const type of events) document.removeEventListener(type, refreshAfterDispatch);
      document.removeEventListener('visibilitychange', refresh);
      if (pendingFrame !== undefined) window.cancelAnimationFrame(pendingFrame);
    };
  }
  invalidateShortcutPresentation();
  return () => {
    presentationListeners.delete(listener);
    if (!presentationListeners.size) {
      detachPresentation?.();
      detachPresentation = undefined;
      displaySnapshot = emptyPresentation;
      lastWorkbenchIndex = emptyIndex;
    }
  };
}

function fallbackShortcutPresentation(): ShortcutPresentation {
  const snapshot = shortcutExtensionSnapshot();
  const settings = useSettingsStore.getState().settings;
  const platform = shortcutPlatform();
  const catalog = resolveKeymap({
    settings: settings?.keymap, legacy: settings?.keybindings, workspaceId: currentShortcutWorkspace(),
    platform, platformPatches: shortcutPlatformPatches(platform), pluginPatches: snapshot.pluginPatches,
    temporaryPatches: snapshot.temporaryPatches,
  });
  const configured = configuredShortcutIndex(catalog, platform === 'mac' ? 'mac' : 'other');
  return { configured, active: configured, discovery: configured, ranked: catalog };
}
export function useShortcutPresentation(): ShortcutPresentation {
  return useSyncExternalStore(subscribeShortcutPresentation, () => displaySnapshot, fallbackShortcutPresentation);
}
