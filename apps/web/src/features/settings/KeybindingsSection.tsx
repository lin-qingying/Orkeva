import { useEffect, useRef, useState } from 'react';
import { Download, Upload } from 'lucide-react';
import { KeymapSettingsSchema, type AppSettings, type AppSettingsPatch, type KeymapBinding, type KeymapPatch, type KeymapPresetId, type KeymapSettings } from '@orkeva/shared';
import { Button } from '../../components/ui/Button';
import { Kbd } from '../../components/ui/Kbd';
import { SectionCard } from '../../components/ui/SectionCard';
import { useSettingsStore } from '../../stores/settingsStore';
import { useGraphStore } from '../../stores/graphStore';
import { useLayoutStore } from '../../stores/layoutStore';
import { useTaskStore } from '../../stores/taskStore';
import { useI18n, type TranslationKey } from '../../subsystems/i18n';
import { KEYBINDING_DEFINITIONS, KEYBINDING_PRESETS } from '../../subsystems/keybindings/registry';
import { canonicalGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import {
  EMPTY_KEYMAP, exportKeymap, importKeymap, resolveKeymap, upsertKeymapPatch, resetKeymapPatch,
} from '../../subsystems/keybindings/keymap';
import { shortcutPlatform, shortcutPlatformPatches, useShortcutExtensions, useShortcutCommands } from '../../subsystems/keybindings/runtime';
import { BindingCaptureButton } from './BindingCaptureButton';
import { BindingEditor, kbInput } from './BindingEditor';
import { CommandMacroPanel } from './CommandMacroPanel';
import { ShortcutDiagnostics } from './ShortcutDiagnostics';
import { belongsTo, matchesSearch, readLayer, validCondition, writeLayer, type Layer } from './keybinding-settings-model';

const knownSources = {
  default: 'kb.source.default', platform: 'kb.source.platform', preset: 'kb.source.preset', plugin: 'kb.source.plugin',
  legacy: 'kb.source.legacy', user: 'kb.source.user', profile: 'kb.source.profile', workspace: 'kb.source.workspace',
  temporary: 'kb.source.temporary', unbound: 'kb.source.unbound',
} as const;
type Row = { binding: KeymapBinding; source: string; title: string; category: string; registered: boolean; editable: boolean };

export function KeybindingsSection() {
  const settings = useSettingsStore(s => s.settings);
  return settings ? <KeybindingPreferences settings={settings} /> : null;
}

function KeybindingPreferences({ settings }: { settings: AppSettings }) {
  const { t } = useI18n();
  const patchSettings = useSettingsStore(s => s.patchSettings);
  const route = useLayoutStore(s => s.route);
  const taskProject = useTaskStore(s => route.kind === 'task' ? s.tasks.find(task => task.id === route.taskId)?.projectId : null);
  const active = useGraphStore(s => s.activeTask);
  const workspaceId = route.kind === 'new_task' ? route.projectId : active?.id === route.taskId ? active.projectId : taskProject ?? null;
  const catalog = useShortcutCommands();
  const extensions = useShortcutExtensions();
  const map = settings.keymap ?? EMPTY_KEYMAP;
  const activeProfile = map.profiles.find(p => p.id === map.activeProfileId);
  const [layerChoice, setLayer] = useState<Layer>('user');
  const layer = layerChoice === 'profile' && !activeProfile || layerChoice === 'workspace' && !workspaceId ? 'user' : layerChoice;
  const [query, setQuery] = useState('');
  const [name, setName] = useState('');
  const [editor, setEditor] = useState<KeymapBinding | null>(null);
  const [message, setMessage] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  const interval = settings.keybindingTapIntervalMs;
  const [delayDraft, setDelayDraft] = useState(String(interval));
  useEffect(() => setDelayDraft(String(interval)), [interval]);
  useEffect(() => { setEditor(null); setConfirmReset(false); }, [layer, workspaceId, map.activeProfileId]);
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
  const visible = [...rows.values()].filter(row => matchesSearch(query, [row.title, row.binding.id, row.binding.commandId, row.category, row.source,
  sourceLabel(row.source), row.binding.when, row.binding.scope, scopeLabel(row.binding.scope), row.binding.combo,
  formatComboLabel(row.binding.combo, t)])).sort((a, b) => a.binding.scope.localeCompare(b.binding.scope) || a.title.localeCompare(b.title));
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
    const conflicting = disable.filter(id => rows.get(id)?.editable);
    return apply(current => {
      let next = upsertKeymapPatch(current, { op: 'bind', binding });
      for (const id of conflicting) next = upsertKeymapPatch(next, { op: 'disable', id });
      return next;
    });
  };
  const selectProfile = (id: string) => {
    setEditor(null); setLayer(id ? 'profile' : 'user');
    void saveMap({ ...currentMap(), activeProfileId: id || undefined });
  };
  const createProfile = () => {
    const title = name.trim(), current = currentMap();
    if (!title || current.profiles.some(p => p.name === title)) { setMessage(t('kb.enterName')); return; }
    const id = 'profile.' + crypto.randomUUID();
    setName(''); setLayer('profile');
    void saveMap({ ...current, activeProfileId: id, profiles: [...current.profiles, { id, name: title, patches: [] }] });
  };
  const choosePreset = (id: KeymapPresetId) => {
    const current = currentMap();
    void saveMap(activeProfile ? { ...current, profiles: current.profiles.map(p => p.id === activeProfile.id ? { ...p, presetId: id } : p) }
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
  const delayCommit = () => {
    const n = Number(delayDraft);
    if (!Number.isFinite(n) || !delayDraft) { setDelayDraft(String(interval)); return; }
    const val = Math.min(1500, Math.max(150, Math.round(n))); setDelayDraft(String(val));
    if (val !== interval) void persist({ keybindingTapIntervalMs: val });
  };
  return <div className="space-y-4 text-[var(--text-primary)]">
    <div className="space-y-1"><p className="text-xs">{t('settings.keybindings.contextHint')}</p>
      <p className="text-[11px] text-[var(--text-muted)]">{t('kb.boundary')}</p></div>
    {message && <p role="status" className="rounded-md bg-[var(--bg-input)] px-3 py-2 text-xs">{message}</p>}
    <details className="rounded-lg border border-[var(--border-subtle)] p-3">
      <summary className="cursor-pointer text-xs font-medium">{t('kb.disclosure')} · {activeProfile?.name ?? t('kb.base')}</summary>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label className="grid gap-1 text-xs">{t('kb.profile')}<select className={kbInput} value={activeProfile?.id ?? ''} onChange={e => selectProfile(e.target.value)}>
          <option value="">{t('kb.base')}</option>{map.profiles.map(p => <option value={p.id} key={p.id}>{p.name}</option>)}</select></label>
        <label className="grid gap-1 text-xs">{t('kb.newProfile')}<input className={kbInput} value={name} maxLength={64} onChange={e => setName(e.target.value)} /></label>
        <Button size="xs" disabled={!name.trim()} onClick={createProfile}>{t('common.create')}</Button>
        <label className="grid gap-1 text-xs">{t('kb.preset')}<select className={kbInput} value={activeProfile?.presetId ?? map.presetId ?? 'default'} onChange={e => choosePreset(e.target.value as KeymapPresetId)}>
          {KEYBINDING_PRESETS.map(p => <option value={p.id} key={p.id}>{t(p.labelKey)}</option>)}</select></label>
      </div>
      <p className="mt-2 text-[11px] text-[var(--text-muted)]">{t('kb.presetHint')}</p>
    </details>
    <div className="flex flex-wrap items-end gap-2">
      <label className="grid gap-1 text-xs">{t('kb.editing')}<select className={kbInput} value={layer} onChange={e => setLayer(e.target.value as Layer)}>
        <option value="user">{t('kb.layerUser')}</option>{activeProfile && <option value="profile">{t('kb.layerProfile')}: {activeProfile.name}</option>}
        {workspaceId && <option value="workspace">{t('kb.layerWorkspace')}: {workspaceId}</option>}</select></label>
      <label className="grid gap-1 text-xs">{t('settings.keybindings.tapInterval')}<input className={kbInput + ' w-24'} type="number" min={150} max={1500}
        value={delayDraft} onChange={e => setDelayDraft(e.target.value)} onBlur={delayCommit} onKeyDown={e => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) e.currentTarget.blur(); }} /></label>
      <Button size="xs" onClick={download}><Download size={12} />{t('settings.keybindings.export')}</Button>
      <Button size="xs" onClick={() => file.current?.click()}><Upload size={12} />{t('settings.keybindings.import')}</Button>
      <input ref={file} type="file" className="hidden" accept=".json,application/json" onChange={e => { const f = e.target.files?.[0]; e.target.value = ''; if (f) void upload(f); }} />
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <input className={kbInput + ' min-w-48 flex-1'} type="search" aria-label={t('kb.search')} placeholder={t('kb.search')} value={query} onChange={e => setQuery(e.target.value)} />
      <BindingCaptureButton interval={interval} onCapture={setQuery} label={t('kb.recordSearch')} />
    </div>
    {editor && <BindingEditor key={editor.id} initial={editor} siblings={effective} interval={interval} onSave={saveRule} onClose={() => setEditor(null)} />}
    <SectionCard title={t('kb.shortcutList')} action={<Button size="xs" variant="ghost" disabled={!patches.length && !(layer === 'user' && Object.keys(settings.keybindings).length)} onClick={() => setConfirmReset(!confirmReset)}>{t('kb.layerReset')}</Button>}>
      {confirmReset && <div className="flex flex-wrap items-center gap-2 p-2 text-xs" role="group">
        {t('kb.layerResetConfirm')}<Button size="xs" onClick={() => { void apply(() => [], Object.keys(settings.keybindings)); setConfirmReset(false); setEditor(null); }}>{t('common.reset')}</Button>
        <Button size="xs" onClick={() => setConfirmReset(false)}>{t('common.cancel')}</Button></div>}
      {!visible.length && <p className="p-3 text-xs">{t('settings.keybindings.noMatches')}</p>}
      {visible.map(row => {
        const b = row.binding, id = b.id;
        const overridden = patches.some(p => belongsTo(p, id)) || (layer === 'user' && Object.hasOwn(settings.keybindings, id));
        return <div key={id} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5">
          <div className="min-w-40 flex-1 space-y-1"><strong className="text-[13px] font-medium">{row.title}</strong>
            {!row.registered && <span className="pl-2 text-[10px] text-amber-600">{t('kb.inactive')}</span>}
            <div className="break-words text-[11px] text-[var(--text-muted)]"><code>{b.commandId}</code> · {scopeLabel(b.scope)} · {sourceLabel(row.source)}
              {b.when && <> · <code>{b.when}</code></>}</div>
          </div>
          <Kbd>{formatComboLabel(b.combo, t)}</Kbd>
          {row.editable && <>
            <Button size="xs" aria-label={t('common.edit') + ': ' + row.title} onClick={() => setEditor({ ...b })}>{t('common.edit')}</Button>
            <Button size="xs" variant="ghost" aria-label={t('kb.alternative') + ': ' + row.title} onClick={() => setEditor({ ...b, id: 'binding.' + crypto.randomUUID(), combo: '' })}>+</Button>
            {b.combo && <Button size="xs" variant="ghost" onClick={() => { void apply(current => upsertKeymapPatch(current, { op: 'disable', id })); }}>{t('settings.keybindings.unbind')}</Button>}
          </>}
          {overridden && <Button size="xs" variant="ghost" onClick={() => { void apply(current => resetKeymapPatch(current, id), [id]); }}>{t('kb.resetLayer')}</Button>}
        </div>;
      })}
    </SectionCard>
    <CommandMacroPanel macros={map.macros ?? []} bind={setEditor} save={macro => {
      const current = currentMap();
      return saveMap({ ...current, macros: [...(current.macros ?? []).filter(m => m.id !== macro.id), macro] });
    }} />
    <ShortcutDiagnostics />
  </div>;
}
