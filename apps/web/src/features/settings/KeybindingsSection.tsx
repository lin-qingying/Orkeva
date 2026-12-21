import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from 'react';
import { CircleAlert, Download, Ellipsis, Info, Layers, Pencil, Plus, RotateCcw, Search, Settings2, Upload, X } from 'lucide-react';
import { KeymapSettingsSchema, type AppSettings, type AppSettingsPatch, type KeymapBinding, type KeymapPatch, type KeymapPresetId, type KeymapSettings } from '@orkeva/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useSettingsStore } from '../../stores/settingsStore';
import { useGraphStore } from '../../stores/graphStore';
import { useProjectStore } from '../../stores/projectStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { KEYBINDING_DEFINITIONS, KEYBINDING_PRESETS } from '../../subsystems/keybindings/registry';
import { canonicalGestureExpression, gestureConflictKind } from '../../subsystems/keybindings/gesture-expression';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import {
  EMPTY_KEYMAP, exportKeymap, importKeymap, resolveKeymap, upsertKeymapPatch, resetKeymapPatch,
} from '../../subsystems/keybindings/keymap';
import { shortcutPlatform, shortcutPlatformPatches, useShortcutExtensions, useShortcutCommands } from '../../subsystems/keybindings/runtime';
import { BindingCaptureButton } from './BindingCaptureButton';
import { BindingEditor } from './BindingEditor';
import { ShortcutKeycaps } from './ShortcutCaptureField';
import { CommandMacroPanel } from './CommandMacroPanel';
import { ShortcutDiagnostics } from './ShortcutDiagnostics';
import { menuAnchor, ShortcutIconButton, ShortcutSettingsMenu, type ShortcutMenuAnchor, type ShortcutMenuItem } from './KeybindingSettingsMenu';
import { KeybindingPreferencesDialog } from './KeybindingPreferencesDialog';
import { belongsTo, matchesSearch, readLayer, validCondition, writeLayer, type Layer } from './keybinding-settings-model';

const knownSources = {
  default: 'kb.source.default', platform: 'kb.source.platform', preset: 'kb.source.preset', plugin: 'kb.source.plugin',
  legacy: 'kb.source.legacy', user: 'kb.source.user', profile: 'kb.source.profile', workspace: 'kb.source.workspace',
  temporary: 'kb.source.temporary', unbound: 'kb.source.unbound',
} as const;
type Sheet = 'profile' | 'options' | 'macro' | 'diagnostics' | 'reset' | { rowId: string };
type Menu = { type: 'profile' | 'tools' | { rowId: string }; anchor: ShortcutMenuAnchor };
type Filter = 'all' | 'modified' | 'unbound';
const editableSource = { default: 0, platform: 0, preset: 0, plugin: 0, legacy: 0, unbound: 0, user: 1, profile: 2, workspace: 3, temporary: 4 };
const layerKeys = { user: 'kb.layerUser', profile: 'kb.layerProfile', workspace: 'kb.layerWorkspace' } as const;
type Row = { binding: KeymapBinding; source: string; title: string; category: string; registered: boolean; editable: boolean };

export function KeybindingsSection() {
  const settings = useSettingsStore(s => s.settings);
  return settings ? <KeybindingPreferences settings={settings} /> : null;
}

function KeybindingPreferences({ settings }: { settings: AppSettings }) {
  const { t, locale } = useI18n();
  const patchSettings = useSettingsStore(s => s.patchSettings);
  const route = useLayoutStore(s => s.route);
  const taskProject = useTaskStore(s => route.kind === 'task' ? s.tasks.find(task => task.id === route.taskId)?.projectId : null);
  const active = useGraphStore(s => s.activeTask);
  const workspaceId = route.kind === 'new_task' ? route.projectId : active?.id === route.taskId ? active.projectId : taskProject ?? null;
  const workspaceName = useProjectStore(s => s.projects.find(project => project.id === workspaceId)?.name);
  const catalog = useShortcutCommands();
  const extensions = useShortcutExtensions();
  const map = settings.keymap ?? EMPTY_KEYMAP;
  const activeProfile = map.profiles.find(p => p.id === map.activeProfileId);
  const [layerChoice, setLayer] = useState<Layer>(() => activeProfile ? 'profile' : 'user');
  const layer = layerChoice === 'profile' && !activeProfile || layerChoice === 'workspace' && !workspaceId ? 'user' : layerChoice;
  const [query, setQuery] = useState('');
  const [gestureQuery, setGestureQuery] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [selectedId, setSelectedId] = useState('');
  const [menu, setMenu] = useState<Menu | null>(null);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [editor, setEditor] = useState<KeymapBinding | null>(null);
  const [message, setMessage] = useState('');
  const [resetting, setResetting] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const rowRefs = useRef(new Map<string, HTMLTableRowElement>());
  const launcher = useRef<HTMLElement | null>(null);
  const interval = settings.keybindingTapIntervalMs;
  useEffect(() => { setEditor(null); }, [layer, workspaceId, map.activeProfileId]);
  const sourceLabel = (v: string) => knownSources[v as keyof typeof knownSources] ? t(knownSources[v as keyof typeof knownSources]) : v;
  const scopeLabel = (s: string) => ['global', 'canvas', 'settings'].includes(s) ? t(('keybinding.scope.' + s) as TranslationKey) : s;
  const patches = readLayer(map, layer, workspaceId);
  const effective = resolveKeymap({
    settings: map, legacy: settings.keybindings, workspaceId: workspaceId ?? undefined, platform: shortcutPlatform(), platformPatches: shortcutPlatformPatches(),
    pluginPatches: extensions.pluginPatches, temporaryPatches: extensions.temporaryPatches
  });
  const catalogById = new Map(catalog.map(c => [c.id, c]));
  const defaults = new Map<string, typeof KEYBINDING_DEFINITIONS[number]>(KEYBINDING_DEFINITIONS.map(d => [d.id, d]));
  const rows = new Map<string, Row>();
  const rowFor = (binding: KeymapBinding, source: string) => {
    const meta = catalogById.get(binding.commandId), def = defaults.get(binding.commandId);
    // Do not serialize effective-only source metadata into a strict persisted binding.
    const { id, commandId, scope, combo, when, priority, args, allowWhileTyping, allowWithModal, platformCombos } = binding;
    const macroId = commandId === 'shortcut.runMacro' && args && typeof args === 'object' && !Array.isArray(args) ? args.id : undefined;
    const macroName = map.macros?.find(m => m.id === macroId)?.name;
    return {
      binding: { id, commandId, scope, combo, when, priority, args, allowWhileTyping, allowWithModal, platformCombos }, source, title: macroName ?? (def ? t(def.labelKey) : meta?.title ?? binding.commandId),
      category: meta?.category ?? binding.scope, registered: Boolean(def || meta),
      editable: def?.customizable !== false
    };
  };
  // Recover labels for disabled rules, without propagating their old gestures as active.
  for (const def of KEYBINDING_DEFINITIONS) {
    const binding = { id: def.id, commandId: def.id, scope: def.scope, combo: '', allowWhileTyping: def.allowWhileTyping, allowWithModal: def.allowWithModal };
    rows.set(binding.id, rowFor(binding, 'unbound'));
  }
  for (const p of [...map.user, ...(activeProfile?.patches ?? []), ...(map.workspaces.find(w => w.workspaceId === workspaceId)?.patches ?? [])]) {
    if (p.op === 'bind' && !rows.has(p.binding.id)) rows.set(p.binding.id, rowFor({ ...p.binding, combo: '' }, 'unbound'));
  }
  for (const binding of effective) rows.set(binding.id, rowFor(binding, binding.source));
  for (const cmd of catalog) {
    if (![...rows.values()].some(row => row.binding.commandId === cmd.id)) {
      const binding = { id: cmd.id, commandId: cmd.id, scope: 'global', combo: '' };
      rows.set(binding.id, rowFor(binding, 'unbound'));
    }
  }
  const overridden = (id: string) => patches.some(p => belongsTo(p, id)) || (layer === 'user' && Object.hasOwn(settings.keybindings, id));
  const canReplace = (id: string) => {
    const row = rows.get(id);
    return Boolean(row?.editable && (editableSource[row.source as keyof typeof editableSource] ?? 0) <= editableSource[layer]);
  };
  const visible = [...rows.values()].filter(row => {
    if (filter === 'modified' && !overridden(row.binding.id)) return false;
    if (filter === 'unbound' && row.binding.combo) return false;
    if (gestureQuery) return gestureConflictKind(gestureQuery, row.binding.combo, shortcutPlatform() === 'mac' ? 'mac' : 'other') === 'exact';
    return matchesSearch(query, [row.title, row.binding.id, row.binding.commandId, row.category, row.source,
      sourceLabel(row.source), row.binding.when, row.binding.scope, scopeLabel(row.binding.scope), row.binding.combo,
      formatComboLabel(row.binding.combo, t)]);
  }).sort((a, b) => a.title.localeCompare(b.title, locale) || a.binding.id.localeCompare(b.binding.id));
  const tabbable = visible.find(row => row.binding.id === selectedId)?.binding.id ?? visible[0]?.binding.id;
  const defaultPreset = map.presetId ?? 'default';
  const schemeLabel = activeProfile?.name ?? t(KEYBINDING_PRESETS.find(p => p.id === defaultPreset)!.labelKey);
  const detail = typeof sheet === 'object' && sheet ? rows.get(sheet.rowId) : undefined;
  const shownLayer = layer !== (activeProfile ? 'profile' : 'user');
  const resetAvailable = patches.length > 0 || (layer === 'user' && Object.keys(settings.keybindings).length > 0);
  const persist = async (patch: AppSettingsPatch): Promise<boolean> => {
    try {
      if (patch.keymap) KeymapSettingsSchema.parse(patch.keymap);
      if (await patchSettings(patch)) return true;
    } catch { /* Show the failed save without dismissing the editor. */ }
    setMessage(t('kb.saveFailed')); return false;
  };
  const saveMap = (next: KeymapSettings) => persist({ keymap: next });
  const currentMap = () => useSettingsStore.getState().settings?.keymap ?? EMPTY_KEYMAP;
  const apply = (fn: (current: KeymapPatch[]) => KeymapPatch[], legacyIds: string[] = []) => {
    const current = currentMap(), nextLayer = fn(readLayer(current, layer, workspaceId));
    const next = writeLayer(current, layer, workspaceId, nextLayer);
    const patch: AppSettingsPatch = { keymap: next };
    if (layer === 'user' && legacyIds.length) {
      const legacy = { ...useSettingsStore.getState().settings?.keybindings };
      for (const id of legacyIds) delete legacy[id];
      patch.keybindings = legacy;
    }
    return persist(patch);
  };
  const saveRule = (binding: KeymapBinding, disable: string[]) => {
    const conflicting = disable.filter(canReplace);
    return apply(current => {
      let next = upsertKeymapPatch(current, { op: 'bind', binding });
      for (const id of conflicting) next = upsertKeymapPatch(next, { op: 'disable', id });
      return next;
    });
  };
  const selectProfile = async (id: string) => {
    if (id === (activeProfile?.id ?? '')) return;
    if (await saveMap({ ...currentMap(), activeProfileId: id || undefined })) setLayer(id ? 'profile' : 'user');
  };
  const createProfile = async (title: string): Promise<boolean> => {
    const current = currentMap();
    if (!title || current.profiles.some(p => p.name === title)) return false;
    const id = 'profile.' + crypto.randomUUID();
    const saved = await saveMap({ ...current, activeProfileId: id, profiles: [...current.profiles, { id, name: title, patches: [] }] });
    if (saved) setLayer('profile');
    return saved;
  };
  const choosePreset = (id: KeymapPresetId | undefined) => {
    const current = currentMap();
    return saveMap(activeProfile ? { ...current, profiles: current.profiles.map(p => p.id === activeProfile.id ? { ...p, presetId: id } : p) }
      : { ...current, presetId: id });
  };
  const upload = async (input: File) => {
    try {
      if (input.size > 256 * 1024) throw new Error('size');
      const patch = importKeymap(await input.text(), { normalizeCombo: canonicalGestureExpression, validateWhen: validCondition });
      if (await persist(patch)) { setEditor(null); setLayer('user'); setMessage(t('settings.keybindings.importSuccess')); }
    } catch { setMessage(t('kb.invalidFile')); }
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
    if (trigger?.isConnected) trigger.focus({ preventScroll: true });
    else search.current?.focus({ preventScroll: true });
  };
  const closeEditor = () => { setEditor(null); restoreLauncher(); };
  const closeSheet = () => { setSheet(null); restoreLauncher(); };
  const openSheet = (value: Sheet) => { rememberLauncher(); setSheet(value); };
  const openEditor = (row: Row, alternative = false) => {
    if (!row.editable) return;
    rememberLauncher();
    setSelectedId(row.binding.id);
    setEditor(alternative ? { ...row.binding, id: 'binding.' + crypto.randomUUID(), combo: '', platformCombos: undefined } : { ...row.binding });
  };
  const openMenu = (type: Menu['type'], anchor: ShortcutMenuAnchor) => setMenu({ type, anchor });
  const dismissMenu = (restoreFocus?: boolean) => {
    if (restoreFocus) menu?.anchor.focus.focus({ preventScroll: true });
    setMenu(null);
  };
  const openRowMenu = (row: Row, event: MouseEvent<HTMLTableRowElement>) => {
    event.preventDefault();
    setSelectedId(row.binding.id);
    openMenu({ rowId: row.binding.id }, { x: event.clientX, y: event.clientY, focus: event.currentTarget });
  };
  const moveRow = (event: KeyboardEvent<HTMLTableRowElement>, index: number, row: Row) => {
    if (event.target !== event.currentTarget || event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && row.editable) {
      event.preventDefault(); openEditor(row); return;
    }
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      openMenu({ rowId: row.binding.id }, { x: rect.left + 20, y: rect.bottom, focus: event.currentTarget });
      return;
    }
    const next = event.key === 'ArrowDown' ? index + 1 : event.key === 'ArrowUp' ? index - 1
      : event.key === 'Home' ? 0 : event.key === 'End' ? visible.length - 1 : -1;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const nextRow = visible[Math.max(0, Math.min(visible.length - 1, next))];
    if (nextRow) rowRefs.current.get(nextRow.binding.id)?.focus();
  };
  const rowActions = (row: Row): ShortcutMenuItem[] => {
    const { id, combo } = row.binding;
    return [
      { id: 'edit', label: t('common.edit'), icon: <Pencil size={13} />, disabled: !row.editable, action: () => openEditor(row) },
      { id: 'alternative', label: t('kb.alternative'), icon: <Plus size={13} />, disabled: !row.editable, action: () => openEditor(row, true) },
      ...(combo ? [{ id: 'same', label: t('kb.showSame'), icon: <Search size={13} />, action: () => { findGesture(combo); search.current?.focus(); } }] : []),
      ...(combo && canReplace(id) ? [{
        id: 'unbind', label: t('settings.keybindings.unbind'), action: () => { void apply(current => upsertKeymapPatch(current, { op: 'disable', id })); },
      }] : []),
      ...(overridden(id) ? [{
        id: 'reset', label: t('kb.resetLayer'), icon: <RotateCcw size={13} />,
        action: () => { void apply(current => resetKeymapPatch(current, id), [id]); },
      }] : []),
      { id: 'details', label: t('kb.details'), icon: <Info size={13} />, separator: true, action: () => openSheet({ rowId: id }) },
    ];
  };
  const menuItems = (): ShortcutMenuItem[] => {
    if (menu?.type === 'profile') return [
      { id: 'base', label: t(KEYBINDING_PRESETS.find(p => p.id === defaultPreset)!.labelKey), selected: !activeProfile, action: () => { void selectProfile(''); } },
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
        { id: 'import', label: t('settings.keybindings.import'), icon: <Upload size={13} />, separator: true, action: () => file.current?.click() },
        { id: 'export', label: t('settings.keybindings.export'), icon: <Download size={13} />, action: download },
        { id: 'reset', label: t('kb.layerReset'), icon: <RotateCcw size={13} />, danger: true, disabled: !resetAvailable, action: () => openSheet('reset') },
      ];
    }
    const row = menu?.type && typeof menu.type === 'object' ? rows.get(menu.type.rowId) : undefined;
    return row ? rowActions(row) : [];
  };
  const editState = selectedId && editor ? rows.get(selectedId) : undefined;
  const bindingLabel = (binding: KeymapBinding) => rows.get(binding.id)?.title ?? catalogById.get(binding.commandId)?.title ?? binding.commandId;

  return <div className="@container flex h-full min-h-0 flex-col gap-2 text-[var(--text-primary)]">
    <div className="flex shrink-0 items-center gap-1.5" role="toolbar" aria-label={t('kb.toolbar')}>
      <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] pl-2.5 pr-0.5 focus-within:border-[var(--accent)]">
        <Search size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
        <input ref={search} className="min-w-0 flex-1 bg-transparent text-[12px] outline-none placeholder:text-[var(--text-muted)]"
          type="text" aria-label={t('kb.search')} placeholder={t('settings.keybindings.searchPlaceholder')} value={query}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={e => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'ArrowDown' && tabbable) { e.preventDefault(); rowRefs.current.get(tabbable)?.focus(); }
          }} />
        {query && <ShortcutIconButton label={t('kb.clearSearch')} onClick={() => { setSearch(''); search.current?.focus(); }}><X size={13} /></ShortcutIconButton>}
        <BindingCaptureButton compact interval={interval} onCapture={findGesture} label={t('kb.recordSearch')} />
      </div>
      <button type="button" aria-label={t('kb.schemeLabel', { name: schemeLabel })} title={t('kb.schemeLabel', { name: schemeLabel })}
        aria-haspopup="menu" aria-expanded={menu?.type === 'profile'}
        onClick={e => menu?.type === 'profile' ? dismissMenu(true) : openMenu('profile', menuAnchor(e.currentTarget))}
        className="flex h-8 min-w-0 max-w-[42%] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2 text-[12px] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-[var(--accent)]">
        <Layers size={14} aria-hidden className="shrink-0 text-[var(--text-muted)]" />
        <span className="truncate @max-[300px]:hidden">{schemeLabel}</span>
      </button>
      <ShortcutIconButton label={t('kb.more')} aria-haspopup="menu" aria-expanded={menu?.type === 'tools'}
        onClick={e => menu?.type === 'tools' ? dismissMenu(true) : openMenu('tools', menuAnchor(e.currentTarget))}><Ellipsis size={18} /></ShortcutIconButton>
      <input ref={file} type="file" className="hidden" accept=".json,application/json" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
    </div>
    {(shownLayer || filter !== 'all') && <div className="flex shrink-0 items-center justify-end gap-2 px-1 text-[11px] text-[var(--text-muted)]">
      {shownLayer && <span className="truncate">{t('kb.editIn', { layer: layer === 'workspace' && workspaceName ? workspaceName : t(layerKeys[layer]) })}</span>}
      {filter !== 'all' && <button type="button" onClick={() => setFilter('all')}
        className="flex items-center gap-1 rounded-md bg-[var(--bg-active)] px-1.5 py-0.5 hover:text-[var(--text-primary)]">
        {t(filter === 'modified' ? 'kb.filterModified' : 'kb.filterUnbound')}<X size={11} aria-label={t('kb.clearFilter')} />
      </button>}
    </div>}
    <div className="min-h-0 flex-1 overflow-auto rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      <table aria-label={t('kb.shortcutList')} className="w-full table-fixed border-separate border-spacing-0 text-left text-[12px]">
        <colgroup><col /><col className="w-[32%] @max-[430px]:w-[38%]" /><col className="w-[22%] @max-[430px]:w-[23%]" /><col className="w-[84px] @max-[430px]:w-[26px]" /></colgroup>
        <thead className="sticky top-0 z-10 bg-[var(--bg-panel)] text-[11px] text-[var(--text-muted)]">
          <tr>
            {[t('kb.commandColumn'), t('kb.shortcutColumn'), t('kb.contextColumn'), ''].map((label, i) => <th key={i} scope="col"
              className="h-7 border-b border-[var(--border-subtle)] px-2.5 font-medium @max-[430px]:px-1.5">{label || <span className="sr-only">{t('kb.actions')}</span>}</th>)}
          </tr>
        </thead>
        <tbody>
          {!visible.length && <tr><td colSpan={4} className="h-20 text-center text-[var(--text-muted)]">{t('settings.keybindings.noMatches')}</td></tr>}
          {visible.map((row, index) => {
            const b = row.binding, id = b.id;
            const selected = selectedId === id;
            const actions = (key: 'edit' | 'add' | 'more') => t(key === 'edit' ? 'common.edit' : key === 'add' ? 'kb.alternative' : 'kb.actions') + ': ' + row.title;
            return <tr key={id}
              ref={node => { if (node) rowRefs.current.set(id, node); else rowRefs.current.delete(id); }}
              tabIndex={id === tabbable ? 0 : -1}
              onFocus={() => setSelectedId(id)}
              onClick={e => { if (!(e.target instanceof Element) || !e.target.closest('button')) e.currentTarget.focus({ preventScroll: true }); }}
              onDoubleClick={e => { if (!(e.target instanceof Element) || !e.target.closest('button')) openEditor(row); }}
              onKeyDown={e => moveRow(e, index, row)} onContextMenu={e => openRowMenu(row, e)}
              className={'group outline-none hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-active)] ' + (selected ? 'bg-[var(--bg-active)]' : '')}>
              <th scope="row" className="h-[32px] overflow-hidden border-b border-[var(--border-subtle)] px-2.5 text-left font-medium @max-[430px]:px-1.5">
                <span className="flex min-w-0 items-center gap-1.5"><span className="truncate" title={row.title}>{row.title}</span>
                  {!row.registered && <span title={t('kb.inactive')} className="shrink-0 text-amber-600 dark:text-amber-400"><CircleAlert size={12} aria-label={t('kb.inactive')} /></span>}
                </span>
              </th>
              <td className="overflow-hidden border-b border-[var(--border-subtle)] px-2.5 @max-[430px]:px-1.5">
                {row.editable ? <button type="button" title={b.combo ? formatComboLabel(b.combo, t) : t('settings.keybindings.unbound')}
                  aria-label={t('kb.editCommand', { command: row.title })} tabIndex={id === tabbable ? 0 : -1}
                  onClick={() => openEditor(row)}
                  className="-ml-1 flex h-6 max-w-[calc(100%+4px)] cursor-pointer items-center overflow-hidden rounded px-1 text-left hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-[var(--accent)]">
                  {b.combo ? <ShortcutKeycaps value={b.combo} /> : <span aria-hidden className="text-[var(--text-muted)]">—</span>}
                </button> : b.combo ? <ShortcutKeycaps value={b.combo} /> : <span title={t('settings.keybindings.unbound')} className="text-[var(--text-muted)]">—</span>}
              </td>
              <td className="truncate border-b border-[var(--border-subtle)] px-2.5 text-[11px] text-[var(--text-muted)] @max-[430px]:px-1.5" title={scopeLabel(b.scope)}>
                {scopeLabel(b.scope)}
              </td>
              <td className="border-b border-[var(--border-subtle)] pr-1">
                <div className={'flex h-[27px] items-center justify-end gap-0.5 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 ' + (selected ? 'opacity-100' : 'opacity-0 [@media(pointer:coarse)]:opacity-100')}>
                  {row.editable && <><ShortcutIconButton label={actions('edit')} className="size-[24px] @max-[430px]:hidden" tabIndex={id === tabbable ? 0 : -1} onClick={() => openEditor(row)}><Pencil size={12} /></ShortcutIconButton>
                    <ShortcutIconButton label={actions('add')} className="size-[24px] @max-[430px]:hidden" tabIndex={id === tabbable ? 0 : -1} onClick={() => openEditor(row, true)}><Plus size={13} /></ShortcutIconButton></>}
                  <ShortcutIconButton label={actions('more')} className="size-[24px]" tabIndex={id === tabbable ? 0 : -1}
                    aria-haspopup="menu" aria-expanded={typeof menu?.type === 'object' && menu.type.rowId === id}
                    onClick={e => openMenu({ rowId: id }, menuAnchor(e.currentTarget))}><Ellipsis size={15} /></ShortcutIconButton>
                </div>
              </td>
            </tr>;
          })}
        </tbody>
      </table>
    </div>
    {message && <div role="status" className="flex shrink-0 items-center justify-between gap-2 rounded-md px-2 text-[11px] text-[var(--text-muted)]">
      <span>{message}</span><ShortcutIconButton label={t('common.close')} onClick={() => setMessage('')}><X size={12} /></ShortcutIconButton>
    </div>}
    {menu && <ShortcutSettingsMenu key={typeof menu.type === 'object' ? menu.type.rowId : menu.type} anchor={menu.anchor}
      label={t(menu.type === 'profile' ? 'kb.profile' : menu.type === 'tools' ? 'kb.more' : 'kb.actions')} items={menuItems()} onDismiss={dismissMenu} />}
    {editor && <BindingEditor key={editor.id} initial={editor} siblings={effective} interval={interval} onSave={saveRule}
      onClose={closeEditor} commandLabel={editState?.binding.commandId === editor.commandId ? editState.title : bindingLabel(editor)}
      bindingLabel={bindingLabel} canReplace={canReplace} />}
    {(sheet === 'profile' || sheet === 'options') && <KeybindingPreferencesDialog view={sheet} close={closeSheet}
      activeProfile={activeProfile} defaultPreset={defaultPreset} profiles={map.profiles} onCreateProfile={createProfile}
      onChoosePreset={choosePreset} interval={interval} onSaveInterval={value => persist({ keybindingTapIntervalMs: value })} />}
    {sheet === 'macro' && <Dialog open nested trapFocus ariaLabel={t('kb.macro')} closeLabel={t('common.close')} onClose={closeSheet} title={t('kb.macro')}>
      <div className="max-h-[70dvh] overflow-auto p-4">
        <CommandMacroPanel embedded macros={map.macros ?? []} bind={binding => { setSheet(null); setEditor(binding); }} save={macro => {
          const current = currentMap();
          return saveMap({ ...current, macros: [...(current.macros ?? []).filter(m => m.id !== macro.id), macro] });
        }} />
      </div>
    </Dialog>}
    {sheet === 'diagnostics' && <Dialog open nested trapFocus ariaLabel={t('kb.trace')} closeLabel={t('common.close')} onClose={closeSheet} title={t('kb.trace')}>
      <div className="max-h-[70dvh] overflow-auto p-4"><ShortcutDiagnostics embedded /></div>
    </Dialog>}
    {detail && <Dialog open nested trapFocus ariaLabel={detail.title} closeLabel={t('common.close')} onClose={closeSheet} title={detail.title} maxWidthClass="max-w-[440px]">
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-3 p-5 text-[12px]">
        {[[t('kb.commandId'), detail.binding.commandId], [t('kb.contextColumn'), scopeLabel(detail.binding.scope)], [t('kb.when'), detail.binding.when],
          [t('kb.source'), sourceLabel(detail.source)], [t('kb.combo'), detail.binding.combo]].map(([label, value]) => <div className="contents" key={label}>
          <dt className="text-[var(--text-muted)]">{label}</dt><dd className="break-all">{value || '—'}</dd>
        </div>)}
      </dl>
    </Dialog>}
    {sheet === 'reset' && <Dialog open nested trapFocus ariaLabel={t('kb.layerReset')} closeLabel={t('common.close')}
      onClose={closeSheet} title={t('kb.layerReset')} maxWidthClass="max-w-[400px]">
      <div className="space-y-4 p-5">
        <p className="text-[12px] text-[var(--text-secondary)]">{t('kb.layerResetConfirm')}</p>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={closeSheet} data-dialog-initial-focus>{t('common.cancel')}</Button>
          <Button variant="danger" disabled={resetting} onClick={() => {
            setResetting(true);
            void apply(() => [], Object.keys(settings.keybindings)).then(saved => { if (saved) closeSheet(); }).finally(() => setResetting(false));
          }}>{t('common.reset')}</Button>
        </div>
      </div>
    </Dialog>}
  </div>;
}
