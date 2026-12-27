import { useEffect, useId, useRef, useState } from 'react';
import { ChevronsDown, ChevronsUp, Download, Ellipsis, Info, Layers, Pencil, Plus, RotateCcw, Search, Settings2, Upload, X } from 'lucide-react';
import { RUN_KEYMAP_MACRO_COMMAND_ID, type AppSettings, type KeymapBinding, type KeymapPresetId } from '@orkeva/shared';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { createOpeningOwner, type OpeningVisit } from '../../components/ui/opening-visit';
import { restoreVisibleFocus } from '../../components/ui/focus-visibility';
import { useEditorComposition } from '../../components/ui/editor-composition';
import { settingsDataEqual, type SettingsIntent } from '../../stores/settings-transaction';
import { useSettingsStore } from '../../stores/settingsStore';
import { useProjectStore } from '../../stores/projectStore';
import { chooseFile } from '../../subsystems/file-chooser';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { KEYBINDING_DEFINITIONS, KEYBINDING_PRESETS } from '../../subsystems/keybindings/registry';
import { canonicalGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { macroBindingId, presentCommandMacro } from '../../subsystems/keybindings/macro-presentation';
import {
  EMPTY_KEYMAP, MAX_KEYMAP_IMPORT_BYTES, exportKeymap, importKeymap, bindingComboForPlatform, resolveKeymapDefinitions, upsertKeymapPatch, resetKeymapPatch,
} from '../../subsystems/keybindings/keymap';
import { currentShortcutWorkspace, shortcutPlatform, shortcutPlatformPatches, useShortcutExtensions, useShortcutCommands, useShortcutWorkspace } from '../../subsystems/keybindings/runtime';
import { BindingCaptureButton } from './BindingCaptureButton';
import { BindingEditor } from './BindingEditor';
import { ShortcutGesturePreview } from '../../components/ui/ShortcutGesturePreview';
import { CommandMacroPanel } from './CommandMacroPanel';
import { macroFingerprint } from './macro-recording-owner';
import { ShortcutDiagnostics } from './ShortcutDiagnostics';
import { menuAnchor, ShortcutSettingsMenu, type ShortcutMenuAnchor, type ShortcutMenuItem } from './KeybindingSettingsMenu';
import { KeybindingPreferencesDialog } from './KeybindingPreferencesDialog';
import { KeybindingTree, commandDetailTarget, primaryCommandRow, type KeybindingTreeCommand, type KeybindingTreeHandle, type TreeMenuTarget } from './KeybindingTree';
import { buildKeybindingTree, keybindingProductCategory, type KeybindingTreeRow } from './keybinding-tree';
import { removeKeybinding, resolveKeybindingEditLayer } from './keybinding-edit-layer';
import { belongsTo, readLayer, validCondition, type Layer } from './keybinding-settings-model';

import { keymapLayerIntent, type KeymapEditScope } from './keymap-settings-intents';

const knownSources = {
  default: 'kb.source.default', platform: 'kb.source.platform', preset: 'kb.source.preset', plugin: 'kb.source.plugin',
  legacy: 'kb.source.legacy', user: 'kb.source.user', profile: 'kb.source.profile', workspace: 'kb.source.workspace',
  temporary: 'kb.source.temporary', unbound: 'kb.source.unbound',
} as const;
type Sheet = 'profile' | 'options' | 'macro' | 'diagnostics' | 'reset' | TreeMenuTarget;
type Menu = { type: 'profile' | 'tools' | TreeMenuTarget; anchor: ShortcutMenuAnchor };
const menuIdentity = (type: Menu['type']) => typeof type === 'string' ? type
  : 'rowId' in type ? 'binding:' + type.rowId : 'command:' + type.commandId;

type Filter = 'all' | 'modified' | 'unbound';
const editableSource = { default: 0, platform: 0, preset: 0, plugin: 0, legacy: 0, unbound: 0, user: 1, profile: 2, workspace: 3, temporary: 4 };
const layerKeys = { user: 'kb.layerUser', profile: 'kb.layerProfile', workspace: 'kb.layerWorkspace' } as const;
type Row = KeybindingTreeRow & { maskedCombo?: string };
const categoryLabels = {
  workbench: 'kb.categoryWorkbench', canvas: 'kb.categoryCanvas', conversation: 'kb.categoryConversation',
  project: 'kb.categoryProject', 'file-picker': 'kb.categoryFilePicker', macro: 'kb.categoryMacro', extension: 'kb.categoryExtension',
} as const;

export async function chooseKeymapImport(returnFocus: HTMLElement | null, signal: AbortSignal) {
  const cancelled = { status: 'cancelled' } as const;
  if (signal.aborted) return cancelled;
  const result = await chooseFile({
    kind: 'open-files',
    accept: ['.json', 'application/json'],
    multiple: false,
    maxFiles: 1,
    maxFileBytes: MAX_KEYMAP_IMPORT_BYTES,
    returnFocus,
  }, { signal });
  if (signal.aborted) return cancelled;
  if (result.status !== 'selected') return result;

  // Recheck the domain-specific file limit before consuming any provider bytes.
  const file = result.files.length === 1 ? result.files[0] : undefined;
  if (!file || file.size > MAX_KEYMAP_IMPORT_BYTES) {
    return { status: 'error', reason: 'invalid-selection' } as const;
  }
  try {
    const raw = await file.text();
    if (signal.aborted) return cancelled;
    const patch = importKeymap(raw, { normalizeCombo: canonicalGestureExpression, validateWhen: validCondition });
    return { status: 'selected', patch } as const;
  } catch {
    return { status: 'error', reason: 'invalid-selection' } as const;
  }
}

export function KeybindingsSection() {
  const settings = useSettingsStore(s => s.settings);
  return settings ? <KeybindingPreferences settings={settings} /> : null;
}

function KeybindingPreferences({ settings }: { settings: AppSettings }) {
  const { t, locale } = useI18n();
  const patchSettingsIntent = useSettingsStore(s => s.patchSettingsIntent);
  const workspaceId = useShortcutWorkspace() ?? null;
  const workspaceName = useProjectStore(s => s.projects.find(project => project.id === workspaceId)?.name);
  const catalog = useShortcutCommands();
  const extensions = useShortcutExtensions();
  const map = settings.keymap ?? EMPTY_KEYMAP;
  const activeProfile = map.profiles.find(p => p.id === map.activeProfileId);
  const [layerChoice, setLayerChoice] = useState<Layer>(() => activeProfile ? 'profile' : 'user');
  const layerRevision = useRef(0);
  const setLayer = (value: Layer) => { layerRevision.current++; setLayerChoice(value); };
  const layer = layerChoice === 'profile' && !activeProfile || layerChoice === 'workspace' && !workspaceId ? 'user' : layerChoice;
  const [query, setQuery] = useState('');
  const [gestureQuery, setGestureQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [menu, setMenu] = useState<Menu | null>(null);
  const menuId = useId();
  const [sheetOwner] = useState(createOpeningOwner<Sheet>);
  const [sheetVisit, setSheetVisit] = useState<OpeningVisit<Sheet> | null>(null);
  const sheet = sheetVisit?.value ?? null;
  const surfaceRevision = useRef(0);
  const live = useRef(false);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; sheetOwner.clear(); surfaceRevision.current++; };
  }, [sheetOwner]);
  const [editor, setEditor] = useState<KeymapBinding | null>(null);
  const editorOwner = useRef<{ scope: KeymapEditScope; layerRevision: number; original: ReturnType<typeof resolveKeymapDefinitions>[number] | undefined } | null>(null);
  const resetOwner = useRef<KeymapEditScope | null>(null);
  const pendingResets = useRef(new Set<OpeningVisit<Sheet>>());
  const [failed, setFailed] = useState<{ id: number; intent: SettingsIntent; pending: boolean; label: string }[]>([]);
  const failureSequence = useRef(0);
  const retrying = useRef(new Set<number>());
  const [message, setMessage] = useState('');
  const [resetting, setResetting] = useState(false);
  const [resetFailed, setResetFailed] = useState(false);
  const pendingImport = useRef<AbortController | null>(null);
  useEffect(() => () => {
    const request = pendingImport.current;
    pendingImport.current = null;
    request?.abort();
  }, [workspaceId]);
  const search = useRef<HTMLInputElement>(null);
  const searchComposition = useEditorComposition();
  const tree = useRef<KeybindingTreeHandle>(null);
  const launcher = useRef<HTMLElement | null>(null);
  const interval = settings.keybindingTapIntervalMs;
  useEffect(() => {
    if (!editorOwner.current) return;
    // A scope transition ends this modal visit, but a submitted transaction
    // may still settle after the dialog is gone.
    editorOwner.current = null;
    setEditor(null);
    requestAnimationFrame(() => {
      if (document.activeElement === document.body) restoreVisibleFocus(search.current);
    });
  }, [layer, workspaceId, map.activeProfileId]);
  const sourceLabel = (v: string) => knownSources[v as keyof typeof knownSources] ? t(knownSources[v as keyof typeof knownSources]) : v;
  const scopeLabel = (s: string) => s === 'file-picker' ? t('keybinding.scope.filePicker')
    : ['global', 'canvas', 'settings'].includes(s) ? t(('keybinding.scope.' + s) as TranslationKey) : s;
  const patches = readLayer(map, layer, workspaceId);
  const platform = shortcutPlatform();
  const keymapInput = {
    settings: map, legacy: settings.keybindings, workspaceId: workspaceId ?? undefined, platform, platformPatches: shortcutPlatformPatches(),
    pluginPatches: extensions.pluginPatches, temporaryPatches: extensions.temporaryPatches,
  };
  const definitions = resolveKeymapDefinitions(keymapInput);
  const effective = definitions.map(binding => ({ ...binding, combo: bindingComboForPlatform(binding, platform) }));
  const { baseBindings } = resolveKeybindingEditLayer(keymapInput, layer);
  const catalogById = new Map(catalog.map(c => [c.id, c]));
  const defaults = new Map<string, typeof KEYBINDING_DEFINITIONS[number]>(KEYBINDING_DEFINITIONS.map(d => [d.id, d]));
  const rows = new Map<string, Row>();
  const macroPresentationFor = (binding: KeymapBinding) => {
    const id = macroBindingId(binding);
    const macro = map.macros?.find(m => m.id === id);
    return macro ? presentCommandMacro(macro, t) : undefined;
  };
  const rowFor = (binding: KeymapBinding, source: string, maskedCombo?: string): Row => {
    const meta = catalogById.get(binding.commandId), def = defaults.get(binding.commandId);
    // Do not serialize effective-only source metadata into a strict persisted binding.
    const { id, commandId, scope, combo, when, priority, args, allowWhileTyping, allowWithModal, platformCombos } = binding;
    const macroIdentity = macroPresentationFor(binding);
    return {
      binding: { id, commandId, scope, combo, when, priority, args, allowWhileTyping, allowWithModal, platformCombos }, source, macroIdentity, title: macroIdentity?.label ?? (def ? t(def.labelKey) : meta?.title ?? binding.commandId),
      category: meta?.category ?? binding.scope, registered: Boolean(def || meta || macroIdentity), maskedCombo,
      editable: def?.customizable !== false
    };
  };
  // Recover labels for disabled rules, without propagating their old gestures as active.
  for (const def of KEYBINDING_DEFINITIONS) {
    const binding = { id: def.id, commandId: def.id, scope: def.scope, combo: '', allowWhileTyping: def.allowWhileTyping, allowWithModal: def.allowWithModal };
    rows.set(binding.id, rowFor(binding, 'unbound', def.defaultCombo));
  }
  for (const binding of baseBindings) rows.set(binding.id, rowFor({ ...binding, combo: '', platformCombos: undefined }, 'unbound', binding.combo));
  for (const p of [...map.user, ...(activeProfile?.patches ?? []), ...(map.workspaces.find(w => w.workspaceId === workspaceId)?.patches ?? [])]) {
    if (p.op === 'bind') rows.set(p.binding.id, rowFor({ ...p.binding, combo: '', platformCombos: undefined }, 'unbound', bindingComboForPlatform(p.binding, platform)));
  }
  for (const binding of effective) rows.set(binding.id, rowFor(binding, binding.source));
  for (const macro of map.macros ?? []) {
    const id = 'macro-key.' + macro.id;
    if (!rows.has(id)) rows.set(id, rowFor({ id, commandId: RUN_KEYMAP_MACRO_COMMAND_ID, combo: '', scope: 'global', args: { id: macro.id } }, 'unbound'));
  }
  const represented = new Set([...rows.values()].map(({ binding }) => binding.commandId));
  for (const cmd of catalog) {
    if (cmd.id !== RUN_KEYMAP_MACRO_COMMAND_ID && !represented.has(cmd.id)) {
      const binding = { id: cmd.id, commandId: cmd.id, scope: 'global', combo: '' };
      rows.set(binding.id, rowFor(binding, 'unbound'));
    }
  }
  const overridden = (id: string) => patches.some(p => belongsTo(p, id)) || (layer === 'user' && Object.hasOwn(settings.keybindings, id));
  const canReplace = (id: string) => {
    const row = rows.get(id);
    return Boolean(row?.editable && (editableSource[row.source as keyof typeof editableSource] ?? 0) <= editableSource[layer]);
  };
  const categoryLabel = (id: string) => categoryLabels[id as keyof typeof categoryLabels] ? t(categoryLabels[id as keyof typeof categoryLabels]) : id;
  const treeRows = [...rows.values()];
  const categories = buildKeybindingTree(treeRows, { locale, categoryLabel });
  const commands = new Map(categories.flatMap(group => group.commands.map(command => [command.id, command] as const)));
  const filterKey = query.trim() || gestureQuery || filter !== 'all' ? JSON.stringify([query.trim(), gestureQuery, filter]) : '';
  const visible = filterKey ? buildKeybindingTree(treeRows, {
    locale, categoryLabel, query, reverseGesture: gestureQuery, filter, isModified: overridden,
    platform: platform === 'mac' ? 'mac' : 'other',
    searchFields: row => [sourceLabel(row.source), scopeLabel(row.binding.scope), formatComboLabel(row.binding.combo, t)],
  }) : categories;
  const defaultPreset = map.presetId ?? 'default';
  const presetName = (id: KeymapPresetId) => t(KEYBINDING_PRESETS.find(p => p.id === id)!.labelKey);
  const inheritedScheme = presetName(activeProfile?.presetId ?? defaultPreset);
  const schemeLabel = activeProfile?.name ?? inheritedScheme;
  const schemeAccessible = activeProfile ? t('kb.schemeWithParent', { name: schemeLabel, preset: inheritedScheme }) : schemeLabel;
  const detailCommand = typeof sheet === 'object' && sheet && 'commandId' in sheet ? commands.get(sheet.commandId) : undefined;
  const detailBinding = typeof sheet === 'object' && sheet && 'rowId' in sheet ? rows.get(sheet.rowId) : undefined;
  const details = detailBinding ? [detailBinding] : detailCommand?.rows.filter(row => row.binding.combo || overridden(row.binding.id)) ?? [];
  const detailTitle = detailBinding?.title ?? detailCommand?.title;
  const shownLayer = layer !== (activeProfile ? 'profile' : 'user');
  const resetAvailable = patches.length > 0 || (layer === 'user' && Object.keys(settings.keybindings).length > 0);
  const captureScope = (): KeymapEditScope => ({
    layer, profileId: map.activeProfileId, workspaceId,
    environment: { platform, platformPatches: keymapInput.platformPatches,
      pluginPatches: keymapInput.pluginPatches, temporaryPatches: keymapInput.temporaryPatches },
  });
  const showFailedIntent = (intent: SettingsIntent, label: string) => {
    if (!live.current) return;
    const id = ++failureSequence.current;
    setFailed(previous => [...previous, { id, intent, pending: false, label }]);
  };
  const persist = async (intent: SettingsIntent, reportFailure: string | false): Promise<boolean> => {
    try {
      if (await patchSettingsIntent(intent)) return true;
    } catch { /* Keep the initiating draft or show its retry action. */ }
    if (reportFailure) showFailedIntent(intent, reportFailure);
    return false;
  };
  const persistSheet = async (visit: OpeningVisit<Sheet>, intent: SettingsIntent, label: string) => {
    if (!sheetOwner.owns(visit)) return false;
    const accepted = await persist(intent, false);
    if (!accepted && !sheetOwner.owns(visit)) showFailedIntent(intent, label);
    return accepted;
  };
  const retry = async (entry: typeof failed[number]) => {
    if (retrying.current.has(entry.id)) return;
    retrying.current.add(entry.id);
    const trigger = document.activeElement;
    const surface = surfaceRevision.current;
    setFailed(previous => previous.map(item => item.id === entry.id ? { ...item, pending: true } : item));
    const accepted = await persist(entry.intent, false);
    retrying.current.delete(entry.id);
    setFailed(previous => accepted ? previous.filter(item => item.id !== entry.id) :
      previous.map(item => item.id === entry.id ? { ...item, pending: false } : item));
    requestAnimationFrame(() => {
      if (live.current && surfaceRevision.current === surface && trigger instanceof HTMLElement && document.activeElement === document.body) {
        restoreVisibleFocus(accepted ? null : trigger, search.current);
      }
    });
  };
  const currentMap = () => useSettingsStore.getState().settings?.keymap ?? EMPTY_KEYMAP;
  const saveRule = async (binding: KeymapBinding, disable: string[]) => {
    const owner = editorOwner.current;
    if (!owner) return false;
    const conflicting = disable.filter(canReplace).map(id => definitions.find(rule => rule.id === id));
    const intent = keymapLayerIntent(owner.scope, (current, view) => {
      // An editor opened from an optimistic binding must not reintroduce a
      // rejected or subsequently replaced version of that same binding.
      if (!settingsDataEqual(view.definitions.find(rule => rule.id === binding.id), owner.original)) return null;
      let next = upsertKeymapPatch(current, { op: 'bind', binding });
      for (const rule of conflicting) {
        if (!rule || !settingsDataEqual(view.definitions.find(item => item.id === rule.id), rule)) return null;
        next = removeKeybinding(next, rule.id, view.inheritedIds);
      }
      return next;
    });
    const accepted = await persist(intent, false);
    // If this modal is still the owner, BindingEditor keeps the exact draft
    // and its normal error action. A rejected earlier scope selection can
    // retire it before settlement; retain its submitted intent separately
    // rather than discard the only copy of a draft or repeat it silently.
    if (!accepted && (editorOwner.current !== owner ||
        layerRevision.current !== owner.layerRevision ||
        currentMap().activeProfileId !== owner.scope.profileId ||
        (currentShortcutWorkspace() ?? null) !== owner.scope.workspaceId)) {
      const scopeName = owner.scope.layer === 'workspace' ? workspaceName ?? owner.scope.workspaceId :
        owner.scope.layer === 'profile' ? activeProfile?.name ?? owner.scope.profileId : t(layerKeys.user);
      showFailedIntent(intent, t('common.edit') + ': ' + (rows.get(binding.id)?.title ?? binding.commandId) + ' (' + scopeName + ')');
    }
    return accepted;
  };
  const selectProfile = async (id: string) => {
    if (id === (activeProfile?.id ?? '')) return;
    const revision = layerRevision.current, surface = surfaceRevision.current;
    const saved = await persist(base => !id || base.keymap.profiles.some(p => p.id === id)
      ? { keymap: { ...base.keymap, activeProfileId: id || undefined } } : null,
      t('kb.schemeLabel', { name: map.profiles.find(p => p.id === id)?.name ?? presetName(defaultPreset) }));
    if (saved && live.current && surfaceRevision.current === surface && layerRevision.current === revision && currentMap().activeProfileId === (id || undefined)) setLayer(id ? 'profile' : 'user');
  };
  const createProfile = async (visit: OpeningVisit<Sheet>, title: string): Promise<boolean> => {
    if (!title) return false;
    const id = 'profile.' + crypto.randomUUID();
    const revision = layerRevision.current;
    const saved = await persistSheet(visit, base => base.keymap.profiles.some(p => p.name === title || p.id === id) ? null :
      { keymap: { ...base.keymap, activeProfileId: id, profiles: [...base.keymap.profiles, { id, name: title, patches: [] }] } }, t('kb.newProfile') + ': ' + title);
    if (saved && sheetOwner.owns(visit) && layerRevision.current === revision && currentMap().activeProfileId === id) setLayer('profile');
    return saved;
  };
  const choosePreset = (visit: OpeningVisit<Sheet>, id: KeymapPresetId | undefined) => {
    const profileId = activeProfile?.id;
    return persistSheet(visit, base => {
      const current = base.keymap;
      if (current.activeProfileId !== profileId || (profileId && !current.profiles.some(p => p.id === profileId))) return null;
      return { keymap: profileId ? { ...current, profiles: current.profiles.map(p => p.id === profileId ? { ...p, presetId: id } : p) }
        : { ...current, presetId: id } };
    }, t('kb.preset') + ': ' + (activeProfile?.name ?? presetName(defaultPreset)));
  };
  const pickImport = async (returnFocus: HTMLElement | null) => {
    if (pendingImport.current) return;
    const request = new AbortController();
    const revision = layerRevision.current, surface = surfaceRevision.current;
    pendingImport.current = request;
    try {
      const result = await chooseKeymapImport(returnFocus, request.signal);
      if (request.signal.aborted || result.status === 'cancelled') return;
      if (result.status === 'error') {
        setMessage(result.reason === 'too-many' ? t('fileChooser.tooMany') : t('kb.invalidFile'));
        return;
      }
      if (await persist(() => result.patch, t('settings.keybindings.import')) && !request.signal.aborted) {
        if (surfaceRevision.current === surface && layerRevision.current === revision) setLayer('user');
        setMessage(t('settings.keybindings.importSuccess'));
      }
    } catch {
      if (!request.signal.aborted) setMessage(t('kb.invalidFile'));
    } finally {
      if (pendingImport.current === request) pendingImport.current = null;
    }
  };
  const download = () => {
    const url = URL.createObjectURL(new Blob([exportKeymap(settings)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = 'orkeva-keybindings.json'; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 0);
  };
  const setSearch = (value: string) => { setQuery(value); setGestureQuery(''); };
  const findGesture = (value: string) => {
    setFilter('all'); setGestureQuery(value); setQuery(formatComboLabel(value, t));
  };
  const rememberLauncher = () => {
    if (document.activeElement instanceof HTMLElement) launcher.current = document.activeElement;
  };
  const restoreLauncher = () => {
    const trigger = launcher.current;
    launcher.current = null;
    restoreVisibleFocus(trigger, search.current);
  };
  const closeEditor = (owner: typeof editorOwner.current) => {
    if (!owner || editorOwner.current !== owner || !live.current) return;
    editorOwner.current = null; setEditor(null); restoreLauncher();
  };
  const closeSheet = (visit: OpeningVisit<Sheet> | null) => {
    if (!live.current || !sheetOwner.retire(visit)) return;
    setSheetVisit(null); restoreLauncher();
  };
  const dismissSheet = () => closeSheet(sheetVisit);
  const openSheet = (value: Sheet) => {
    surfaceRevision.current++;
    rememberLauncher();
    if (value === 'reset') { resetOwner.current = captureScope(); setResetFailed(false); setResetting(false); }
    setSheetVisit(sheetOwner.open(value));
  };
  const openEditor = (row: Row, alternative = false, fromDetails = false) => {
    if (!row.editable) return;
    surfaceRevision.current++;
    if (fromDetails) { sheetOwner.retire(sheetVisit); setSheetVisit(null); } else rememberLauncher();
    // The row shows an effective platform gesture; the editor needs the persisted fallback.
    const definition = definitions.find(binding => binding.id === row.binding.id);
    editorOwner.current = { scope: captureScope(), layerRevision: layerRevision.current, original: alternative ? undefined : definition };
    setEditor(alternative ? { ...row.binding, id: 'binding.' + crypto.randomUUID(), combo: '', platformCombos: undefined } :
      { ...row.binding, combo: definition?.combo ?? row.binding.combo });
  };
  const dismissMenu = (restoreFocus?: boolean) => {
    if (restoreFocus) restoreVisibleFocus(menu?.anchor.focus, search.current);
    setMenu(null);
  };
  const openMenu = (type: Menu['type'], anchor: ShortcutMenuAnchor) => {
    if (menu && menuIdentity(type) === menuIdentity(menu.type) && anchor.focus === menu.anchor.focus &&
        anchor.kind === 'trigger' && menu.anchor.kind === 'trigger' && anchor.openingEvent?.type === 'click') {
      dismissMenu(true);
      return;
    }
    surfaceRevision.current++;
    setMenu({ type, anchor });
  };
  const unbindRule = (id: string) => {
    if (!canReplace(id)) return;
    const expected = definitions.find(rule => rule.id === id);
    void persist(keymapLayerIntent(captureScope(), (current, view) => {
      const actual = view.definitions.find(rule => rule.id === id);
      if (!actual || !bindingComboForPlatform(actual, platform)) return current;
      if (!settingsDataEqual(actual, expected)) return null;
      return removeKeybinding(current, id, view.inheritedIds);
    }), t('settings.keybindings.unbind') + ': ' + (rows.get(id)?.title ?? id));
  };
  const resetRule = (id: string) => {
    if (!overridden(id)) return;
    const expected = patches.find(p => belongsTo(p, id)), legacy = settings.keybindings[id];
    void persist(keymapLayerIntent(captureScope(), (current, _view, base) => {
      const actual = current.find(p => belongsTo(p, id));
      const actualLegacy = layer === 'user' ? base.keybindings[id] : undefined;
      if (!actual && actualLegacy === undefined) return current;
      return settingsDataEqual(actual, expected) && (layer !== 'user' || actualLegacy === legacy)
        ? resetKeymapPatch(current, id) : null;
    }, [id]), t('kb.resetLayer') + ': ' + (rows.get(id)?.title ?? id));
  };
  const rowActions = (row: Row, detail: TreeMenuTarget, showBindingActions = true): ShortcutMenuItem[] => {
    const { id, combo } = row.binding;
    return [
      { id: 'edit', label: t(combo ? 'common.edit' : 'kb.addShortcut'), icon: <Pencil size={13} />, disabled: !row.editable, action: () => openEditor(row) },
      ...(combo ? [{ id: 'alternative', label: t('kb.alternative'), icon: <Plus size={13} />, disabled: !row.editable, action: () => openEditor(row, true) }] : []),
      ...(combo ? [{ id: 'same', label: t('kb.showSame'), icon: <Search size={13} />, action: () => { findGesture(combo); search.current?.focus(); } }] : []),
      ...(showBindingActions && combo && canReplace(id) ? [{ id: 'unbind', label: t('settings.keybindings.unbind'), action: () => unbindRule(id) }] : []),
      ...(showBindingActions && overridden(id) ? [{
        id: 'reset', label: t('kb.resetLayer'), icon: <RotateCcw size={13} />, action: () => resetRule(id),
      }] : []),
      { id: 'details', label: t('kb.details'), icon: <Info size={13} />, separator: true, action: () => openSheet(detail) },
    ];
  };
  const commandActions = (command: KeybindingTreeCommand): ShortcutMenuItem[] => {
    const target = commandDetailTarget(command, overridden);
    const row = 'rowId' in target ? command.rows.find(({ binding }) => binding.id === target.rowId) : primaryCommandRow(command);
    return row ? rowActions(row, target, 'rowId' in target) : [];
  };
  const menuItems = (): ShortcutMenuItem[] => {
    if (menu?.type === 'profile') return [
      { id: 'base', label: presetName(defaultPreset), selected: !activeProfile, action: () => { void selectProfile(''); } },
      ...map.profiles.map(profile => ({ id: profile.id, label: profile.name, selected: profile.id === activeProfile?.id, action: () => { void selectProfile(profile.id); } })),
      { id: 'manage', label: t('kb.disclosure'), icon: <Settings2 size={13} />, separator: true, action: () => openSheet('profile') },
    ];
    if (menu?.type === 'tools') {
      const layers = (['user', ...(activeProfile ? ['profile'] : []), ...(workspaceId ? ['workspace'] : [])] as Layer[]);
      const filters = { all: 'kb.filterAll', modified: 'kb.filterModified', unbound: 'kb.filterUnbound' } as const;
      return [
        ...layers.map(option => ({ id: option, label: t('kb.editIn', { layer: t(layerKeys[option]) }), selected: option === layer,
          action: () => setLayer(option) })),
        ...(Object.keys(filters) as Filter[]).map((option, i) => ({ id: option, label: t(filters[option]), selected: option === filter,
          separator: i === 0, action: () => setFilter(option) })),
        { id: 'options', label: t('kb.options'), icon: <Settings2 size={13} />, separator: true, action: () => openSheet('options') },
        { id: 'macros', label: t('kb.macro'), action: () => openSheet('macro') },
        { id: 'diagnostics', label: t('kb.trace'), action: () => openSheet('diagnostics') },
        { id: 'import', label: t('settings.keybindings.import'), icon: <Upload size={13} />, separator: true, action: () => void pickImport(menu.anchor.focus ?? search.current) },
        { id: 'export', label: t('settings.keybindings.export'), icon: <Download size={13} />, action: download },
        { id: 'reset', label: t('kb.layerReset'), icon: <RotateCcw size={13} />, danger: true, disabled: !resetAvailable, action: () => openSheet('reset') },
      ];
    }
    if (menu?.type && typeof menu.type === 'object') {
      const target = menu.type;
      if ('commandId' in target) {
        const command = commands.get(target.commandId);
        return command ? commandActions(command) : [];
      }
      const row = rows.get(target.rowId);
      return row ? rowActions(row, target) : [];
    }
    return [];
  };
  const bindingLabel = (binding: KeymapBinding) => {
    const definition = defaults.get(binding.commandId);
    return rows.get(binding.id)?.title ?? macroPresentationFor(binding)?.label ?? (definition ? t(definition.labelKey) : catalogById.get(binding.commandId)?.title ?? binding.commandId);
  };
  const bindingGroup = (binding: KeymapBinding) => categoryLabel(keybindingProductCategory(binding.commandId, rows.get(binding.id)?.category ?? catalogById.get(binding.commandId)?.category ?? binding.scope));

  const renderedEditorOwner = editorOwner.current;
  return <div className="@container flex h-full min-h-0 flex-col gap-2 text-[var(--text-primary)]">
    <div className="flex shrink-0 items-center gap-2">
      <ActionButton variant="plain" label={t('kb.schemeLabel', { name: schemeAccessible })} aria-label={t('kb.schemeLabel', { name: schemeAccessible })}
        aria-haspopup="menu" aria-expanded={menu?.type === 'profile'} aria-controls={menu?.type === 'profile' ? menuId : undefined}
        onClick={e => openMenu('profile', menuAnchor(e.currentTarget, false, e.nativeEvent))}
        className="flex h-8 min-w-0 max-w-[58%] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2 text-ui-12px hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-[var(--accent)]">
        <Layers size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
        <span className="truncate">{schemeLabel}</span>
      </ActionButton>
      {activeProfile && <span className="min-w-0 flex-1 truncate text-ui-11px text-[var(--text-muted)]" title={t('kb.basedOn', { preset: inheritedScheme })}>
        {t('kb.basedOn', { preset: inheritedScheme })}
      </span>}
      <IconButton label={t('kb.more')} icon={<Ellipsis size={18} />} className="ml-auto" aria-haspopup="menu" aria-expanded={menu?.type === 'tools'}
        aria-controls={menu?.type === 'tools' ? menuId : undefined}
        onClick={e => openMenu('tools', menuAnchor(e.currentTarget, true, e.nativeEvent))} />
    </div>
    <div className="flex shrink-0 items-center gap-1.5" role="toolbar" aria-label={t('kb.toolbar')}>
      <IconButton label={t('kb.expandCategories')} icon={<ChevronsDown size={15} />} disabled={!visible.length} onClick={() => tree.current?.expandAll(true)} />
      <IconButton label={t('kb.collapseCategories')} icon={<ChevronsUp size={15} />} disabled={!visible.length} onClick={() => tree.current?.expandAll(false)} />
      <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] pl-2.5 pr-0.5 focus-within:border-[var(--accent)]">
        <Search size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
        <input ref={search} className="min-w-0 flex-1 bg-transparent text-ui-12px outline-none placeholder:text-[var(--text-muted)]"
          type="text" aria-label={t('kb.search')} placeholder={t('settings.keybindings.searchPlaceholder')} value={query}
          onChange={e => setSearch(e.target.value)}
          {...searchComposition.bindings}
          onKeyDown={e => {
            if (e.defaultPrevented || searchComposition.isProtected(e) || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
            if (e.key === 'ArrowDown') { e.preventDefault(); tree.current?.focusSelection(); }
          }} />
        {query && <IconButton label={t('kb.clearSearch')} icon={<X size={13} />} onClick={() => { setSearch(''); search.current?.focus(); }} />}
        <BindingCaptureButton compact interval={interval} onCapture={findGesture} label={t('kb.recordSearch')} />
      </div>
    </div>
    {(shownLayer || filter !== 'all') && <div className="flex shrink-0 items-center justify-end gap-2 px-1 text-ui-11px text-[var(--text-muted)]">
      {shownLayer && <span className="truncate">{t('kb.editIn', { layer: layer === 'workspace' && workspaceName ? workspaceName : t(layerKeys[layer]) })}</span>}
      {filter !== 'all' && <ActionButton type="button" variant="plain" label={t('kb.clearFilter')}
        aria-label={t('kb.clearFilter') + ': ' + t(filter === 'modified' ? 'kb.filterModified' : 'kb.filterUnbound')}
        onClick={() => setFilter('all')}
        className="flex items-center gap-1 rounded-md bg-[var(--bg-active)] px-1.5 py-0.5 hover:text-[var(--text-primary)]">
        {t(filter === 'modified' ? 'kb.filterModified' : 'kb.filterUnbound')}<X size={11} aria-hidden="true" />
      </ActionButton>}
    </div>}
    <KeybindingTree ref={tree} groups={visible} filterKey={filterKey} emphasizeMatches={Boolean(gestureQuery)} menuId={menuId}
      openMenu={menu?.type && typeof menu.type === 'object' ? menu.type : undefined} onMenu={openMenu} onEdit={openEditor} />
    {message && <div role="status" className="flex shrink-0 items-center justify-between gap-2 rounded-md px-2 text-ui-11px text-[var(--text-muted)]">
      <span>{message}</span><IconButton label={t('common.close')} icon={<X size={12} />} onClick={() => setMessage('')} />
    </div>}
    {failed.map(entry => <div key={entry.id} role="status" className="flex shrink-0 items-center gap-2 rounded-md px-2 text-ui-11px text-[var(--text-muted)]">
      <span className="flex-1">{entry.label}: {t('kb.saveFailed')}</span>
      <Button variant="ghost" size="xs" aria-label={t('kb.retrySaveFor', { action: entry.label })} disabled={entry.pending} onClick={() => void retry(entry)}>{t('kb.retrySave')}</Button>
      <IconButton label={t('common.close')} icon={<X size={12} />} onClick={() => setFailed(previous => previous.filter(item => item.id !== entry.id))} />
    </div>)}
    {menu && <ShortcutSettingsMenu key={menuIdentity(menu.type)} id={menuId} anchor={menu.anchor} fallbackFocus={search.current}
      label={t(menu.type === 'profile' ? 'kb.profile' : menu.type === 'tools' ? 'kb.more' : 'kb.actions')} items={menuItems()} onDismiss={dismissMenu} />}
    {editor && <BindingEditor key={editor.id} initial={editor} siblings={effective} interval={interval} onSave={saveRule}
      onClose={() => closeEditor(renderedEditorOwner)} commandLabel={bindingLabel(editor)} commandGroup={bindingGroup(editor)}
      bindingLabel={bindingLabel} bindingGroup={bindingGroup} canReplace={canReplace} />}
    {sheetVisit && (sheet === 'profile' || sheet === 'options') && <KeybindingPreferencesDialog key={sheetVisit.id} view={sheet} close={dismissSheet}
      activeProfile={activeProfile} defaultPreset={defaultPreset} profiles={map.profiles} onCreateProfile={name => createProfile(sheetVisit, name)}
      onChoosePreset={value => choosePreset(sheetVisit, value)} interval={interval} onSaveInterval={value => persistSheet(sheetVisit, () => ({ keybindingTapIntervalMs: value }), t('settings.keybindings.tapInterval'))} />}
    {sheet === 'macro' && <Dialog key={sheetVisit?.id} open nested ariaLabel={t('kb.macro')} closeLabel={t('common.close')} onClose={dismissSheet} title={t('kb.macro')}>
      <div className="max-h-[70dvh] overflow-auto p-4">
        <CommandMacroPanel embedded macros={map.macros ?? []} bind={binding => {
          if (!sheetOwner.retire(sheetVisit)) return;
          surfaceRevision.current++;
          editorOwner.current = { scope: captureScope(), layerRevision: layerRevision.current, original: definitions.find(rule => rule.id === binding.id) };
          setSheetVisit(null); setEditor(binding);
        }} save={async (macro, recordingBaseline) => {
          const baseline = recordingBaseline !== undefined ? recordingBaseline : macroFingerprint(currentMap().macros?.find(m => m.id === macro.id));
          const accepted = await persist(base => {
            const current = base.keymap;
            if (macroFingerprint(current.macros?.find(m => m.id === macro.id)) !== baseline) return null;
            return { keymap: { ...current, macros: [...(current.macros ?? []).filter(m => m.id !== macro.id), macro] } };
          }, false);
          return accepted && (recordingBaseline === undefined ||
            macroFingerprint(currentMap().macros?.find(m => m.id === macro.id)) === macroFingerprint(macro));
        }} />
      </div>
    </Dialog>}
    {sheet === 'diagnostics' && <Dialog key={sheetVisit?.id} open nested ariaLabel={t('kb.trace')} closeLabel={t('common.close')} onClose={dismissSheet} title={t('kb.trace')}>
      <div className="max-h-[70dvh] overflow-auto p-4"><ShortcutDiagnostics embedded /></div>
    </Dialog>}
    {detailTitle && <Dialog key={sheetVisit?.id} open nested ariaLabel={detailTitle} closeLabel={t('common.close')} onClose={dismissSheet} title={detailTitle} maxWidthClass="max-w-[500px]">
      <div className="max-h-[70dvh] divide-y divide-[var(--border-subtle)] overflow-auto px-5">
        {details.map(row => <div className="space-y-2 py-4" key={row.binding.id}>
          {(row.binding.combo || row.maskedCombo) && <div className="flex items-center gap-2">
            <ShortcutGesturePreview value={row.binding.combo || row.maskedCombo!} className={row.binding.combo ? '' : 'opacity-60'} />
            {!row.binding.combo && <span className="text-ui-11px text-[var(--text-muted)]">{t('settings.keybindings.unbound')}</span>}
          </div>}
          <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-ui-12px">
            {[[t('kb.commandId'), row.binding.commandId], [t('kb.contextColumn'), scopeLabel(row.binding.scope)], [t('kb.when'), row.binding.when],
              [t('kb.source'), sourceLabel(row.source)], [t('kb.combo'), row.binding.combo]].map(([label, value]) => <div className="contents" key={label}>
              <dt className="text-[var(--text-muted)]">{label}</dt><dd className="break-all">{value || '—'}</dd>
            </div>)}
          </dl>
          {detailCommand && <div className="flex flex-wrap justify-end gap-1">
            {row.editable && <Button size="xs" variant="ghost" onClick={() => openEditor(row, false, true)}>{t('common.edit')}</Button>}
            {row.binding.combo && canReplace(row.binding.id) && <Button size="xs" variant="ghost" onClick={() => unbindRule(row.binding.id)}>{t('settings.keybindings.unbind')}</Button>}
            {overridden(row.binding.id) && <Button size="xs" variant="ghost" onClick={() => resetRule(row.binding.id)}>{t('kb.resetLayer')}</Button>}
          </div>}
        </div>)}
      </div>
    </Dialog>}
    {sheet === 'reset' && <Dialog key={sheetVisit?.id} open nested ariaLabel={t('kb.layerReset')} closeLabel={t('common.close')}
      onClose={dismissSheet} title={t('kb.layerReset')} maxWidthClass="max-w-[400px]">
      <div className="space-y-4 p-5">
        <p className="text-ui-12px text-[var(--text-secondary)]">{t('kb.layerResetConfirm')}</p>
        {resetFailed && <p role="alert">{t('kb.saveFailed')}</p>}
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={dismissSheet} data-dialog-initial-focus>{t('common.cancel')}</Button>
          <Button variant="danger" disabled={resetting} onClick={() => {
            const visit = sheetVisit, owner = resetOwner.current;
            if (!visit || !sheetOwner.owns(visit) || !owner || pendingResets.current.has(visit)) return;
            pendingResets.current.add(visit);
            setResetting(true); setResetFailed(false);
            void persistSheet(visit, keymapLayerIntent(owner, () => [], 'all'), t('kb.layerReset'))
              .then(saved => {
                if (!sheetOwner.owns(visit)) return;
                if (saved) closeSheet(visit); else setResetFailed(true);
              }).finally(() => { pendingResets.current.delete(visit); if (sheetOwner.owns(visit)) setResetting(false); });
          }}>{t('common.reset')}</Button>
        </div>
      </div>
    </Dialog>}
  </div>;
}
