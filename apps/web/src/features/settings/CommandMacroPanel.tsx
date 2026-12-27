import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { KeymapMacroSchema, RUN_KEYMAP_MACRO_COMMAND_ID, type KeymapBinding, type KeymapMacro } from '@orkeva/shared';
import { ActionButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { useI18n } from '../../subsystems/i18n';
import { presentCommandMacro, presentMacroRunResult } from '../../subsystems/keybindings/macro-presentation';
import { invokeShortcutCommand, shortcutCommands } from '../../subsystems/keybindings/runtime';
import { compactFieldClassName } from '../../components/ui/Input';
import { ScrollableReadingRegion } from '../../components/ui/ScrollableReadingRegion';
import { createMacroDraftSaveOwner } from './macro-draft-save';
import { validCondition } from './keybinding-settings-model';
import { createMacroRecordingOwner, macroFingerprint, recordingConfigMatches } from './macro-recording-owner';

const recordingOwner = createMacroRecordingOwner(shortcutCommands, () => 'macro.' + crypto.randomUUID());

/** Only approved command IDs/arguments enter a macro. Recording survives closing Settings,
 * so commands can be performed in their actual canvas context. It never captures DOM input. */
export function CommandMacroPanel({ macros, save, bind, embedded = false }: {
  macros: readonly KeymapMacro[];
  embedded?: boolean;
  save: (macro: KeymapMacro, recordingBaseline?: string | null) => Promise<boolean>;
  bind: (binding: KeymapBinding) => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const [owner] = useState(createMacroDraftSaveOwner);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const [localId, setId] = useState('');
  const [localName, setName] = useState('');
  const [localSteps, setSteps] = useState('[]');
  const localBaseline = useRef<KeymapMacro | undefined>(undefined);
  const recordingDraft = useSyncExternalStore(recordingOwner.subscribe, recordingOwner.snapshot, recordingOwner.snapshot);
  const id = recordingDraft?.target ?? localId;
  const name = recordingDraft?.name ?? localName;
  const steps = recordingDraft?.steps ?? localSteps;
  const recording = Boolean(recordingDraft?.recorder);
  const recordingConflict = recordingDraft ? !recordingConfigMatches(recordingDraft, macros) && !recordingDraft.saving : false;
  const recordingNeedsDecision = recordingDraft?.recorded !== null && recordingDraft?.recorded !== undefined;
  const busy = saving || Boolean(recordingDraft?.saving);
  const lockedTarget = !!recordingDraft && (recording || recordingDraft.saving || recordingDraft.notice !== 'saved');
  const [notice, setNotice] = useState('');
  const [active, setActive] = useState<string | null>(null);
  const abort = useRef<AbortController | null>(null);
  const load = (macro?: KeymapMacro) => {
    if (recordingDraft && !recordingOwner.discard(recordingDraft.visit)) return;
    owner.select(macro?.id ?? ''); localBaseline.current = macro; setSaveError(false);
    setId(macro?.id ?? ''); setName(macro?.name ?? ''); setSteps(JSON.stringify(macro?.steps ?? [], null, 2)); setNotice('');
  };
  // Release a successfully saved recording into ordinary editor state. If
  // its own save completed while Settings was closed, the next mount
  // performs the same handoff using only the current saved configuration.
  useEffect(() => {
    if (recordingDraft?.notice !== 'saved' || recordingOwner.snapshot() !== recordingDraft) return;
    const current = macros.find(macro => macro.id === recordingDraft.identity);
    const saved = recordingConfigMatches(recordingDraft, macros);
    if (!recordingOwner.discard(recordingDraft.visit)) return;
    owner.select(current?.id ?? ''); localBaseline.current = current;
    setId(current?.id ?? ''); setName(current?.name ?? ''); setSteps(JSON.stringify(current?.steps ?? [], null, 2));
    setSaveError(false); setNotice(saved ? (zh ? '已保存命令宏。' : 'Macro saved.') : '');
  }, [recordingDraft, macros, owner, zh]);
  const edit = () => { owner.edit(); setNotice(''); setSaveError(false); };
  const change = (field: 'name' | 'steps', value: string) => {
    edit();
    if (recordingDraft) recordingOwner.edit(recordingDraft.visit, field, value);
    else if (field === 'name') setName(value);
    else setSteps(value);
  };
  const saveDraft = async () => {
    if (!name.trim() || recording || busy || recordingNeedsDecision || recordingConflict) return;
    const ticket = recordingDraft ? null : owner.reserve(() => 'macro.' + crypto.randomUUID());
    if (!recordingDraft && !ticket) return;
    let macro: KeymapMacro;
    try {
      if (steps.length > 65536) throw new Error('limit');
      macro = KeymapMacroSchema.parse({ id: recordingDraft?.identity ?? ticket!.id, name: name.trim(), steps: JSON.parse(steps) });
      if (!macro.steps.every(step => !step.when || validCondition(step.when))) throw new Error('condition');
    } catch {
      if (ticket) owner.finish(ticket); setSaveError(true);
      setNotice(zh ? '无效的命令步骤。请输入 1–100 个有效步骤；命令宏不可嵌套。' : 'Invalid macro. Provide 1–100 command steps; nested macros are not allowed.');
      return;
    }
    setSaveError(false); setNotice('');
    if (recordingDraft) {
      const recordingTicket = recordingOwner.reserveSave(recordingDraft, macro, macros);
      if (!recordingTicket) return;
      let accepted = false;
      try { accepted = await save(macro, recordingTicket.baseline); } catch { /* Keep the recording draft for retry. */ }
      recordingOwner.finishSave(recordingTicket, accepted);
      return;
    }
    setSaving(true);
    let accepted = false;
    try { accepted = await save(macro, macroFingerprint(localBaseline.current)); } catch { /* The draft always remains available for an explicit retry. */ }
    const result = owner.finish(ticket!);
    setSaving(false);
    if (result === 'retired') return;
    if (!accepted) { setSaveError(true); setNotice(t('kb.saveFailed')); return; }
    setId(macro.id); localBaseline.current = macro;
    if (result === 'edited') {
      setNotice(zh ? '先前的版本已保存；当前修改尚未保存。' : 'Earlier version saved. Your current edits are not saved.');
    } else {
      setName(macro.name); setSteps(JSON.stringify(macro.steps, null, 2));
      setNotice(zh ? '已保存命令宏。' : 'Macro saved.');
    }
  };
  const toggle = () => {
    edit();
    if (recordingDraft?.recorder) { recordingOwner.stop(recordingDraft.visit); return; }
    if (busy || recordingNeedsDecision || recordingConflict) return;
    const baseline = recordingDraft ? recordingDraft.baseline : macroFingerprint(localBaseline.current);
    const original = recordingDraft ? macros.find(macro => macro.id === recordingDraft.identity) : localBaseline.current;
    const originalSteps = JSON.stringify(original?.steps ?? [], null, 2);
    recordingOwner.start({ target: id, name, steps,
      baseline, preserveSteps: steps !== originalSteps }, recordingDraft?.visit);
  };
  const run = async (macro: KeymapMacro) => {
    if (abort.current) return;
    const controller = new AbortController(); abort.current = controller; setActive(macro.id); setNotice('');
    try {
      const result = await invokeShortcutCommand(RUN_KEYMAP_MACRO_COMMAND_ID, { args: { id: macro.id }, signal: controller.signal });
      setNotice(presentMacroRunResult(macro, result, t));
    } catch (error) { setNotice(presentMacroRunResult(macro, { status: 'failed', error }, t)); }
    finally { if (abort.current === controller) { abort.current = null; setActive(null); } }
  };
  const selected = macros.find(macro => macro.id === id);
  const recordingNotice = recordingDraft && ({
    '': '', empty: zh ? '没有录到可记录的命令，已保留原草稿。' : 'No recordable commands were invoked. Your draft was retained.',
    cancelled: zh ? '已取消录制，已保留原草稿。' : 'Recording cancelled. Your draft was retained.',
    lost: zh ? '录制已结束，已保留原草稿。' : 'Recording is no longer active. Your draft was retained.',
    failed: t('kb.saveFailed'),
    saved: zh ? '已保存命令宏。' : 'Macro saved.',
    'earlier-saved': zh ? '先前的版本已保存；当前修改尚未保存。' : 'Earlier version saved. Your current edits are not saved.',
  } as const)[recordingDraft.notice];
  const runLabel = zh ? '运行已保存的宏' : 'Run saved macro';
  const content = <div className="space-y-2 text-xs">
    {!embedded && <p className="text-[var(--text-muted)]">{zh ? '只录入允许记录的命令，不录入按键或聊天内容。开始后可关闭设置，执行操作，再回来停止并保存。' : 'Only commands that opt in are recorded, not keys or chat text. Start, close Settings, perform actions, then return to stop and save.'}</p>}
    <div className="flex flex-wrap items-center gap-2">
      <select className={compactFieldClassName('min-w-0 max-w-full')} aria-label={t('kb.macro')} value={id} disabled={lockedTarget} onChange={e => load(macros.find(m => m.id === e.target.value))}>
        <option value="">{zh ? '新命令宏' : 'New macro'}</option>{id && !selected && <option value={id}>{id}</option>}{macros.map(m => <option key={m.id} value={m.id}>{presentCommandMacro(m, t).label}</option>)}
      </select>
      <Button size="xs" aria-pressed={recording} disabled={!recording && (busy || recordingNeedsDecision || recordingConflict)} onClick={toggle}>{recording ? (zh ? '停止录制' : 'Stop recording') : (zh ? '录制命令' : 'Record commands')}</Button>
      {recording && recordingDraft && <Button size="xs" onClick={() => { edit(); recordingOwner.cancel(recordingDraft.visit); }}>{zh ? '取消录制' : 'Cancel recording'}</Button>}
    </div>
    {recording && <p role="status">{zh ? '正在录制当前命令宏。停止或取消录制后可保存或舍弃草稿。' : 'Recording this macro. Stop or cancel recording, then save or discard the draft.'}</p>}
    {selected && <p aria-hidden="true" className="break-all text-ui-11px text-[var(--text-muted)]">{presentCommandMacro(selected, t).identity}</p>}
    <label className="grid gap-1">{zh ? '宏名称' : 'Macro name'}<input className={compactFieldClassName()} value={name} maxLength={120} onChange={e => change('name', e.target.value)} /></label>
    <label className="grid gap-1">{zh ? '有序命令步骤（JSON）' : 'Ordered command steps (JSON)'}
      <textarea className={compactFieldClassName('min-h-20 font-mono')} value={steps} maxLength={65536} onChange={e => change('steps', e.target.value)}
        placeholder={'[{"id":"toggleSidebar"}]'} /></label>
    {recordingDraft && recordingNeedsDecision && <div className="space-y-2">
      <p role="status">{zh ? '已保留手动编辑的步骤和录制结果。请选择要保存的步骤。' : 'Your manual steps and recording are both retained. Choose which steps to save.'}</p>
      <ScrollableReadingRegion label={zh ? '录制的命令步骤' : 'Recorded command steps'}
        className="max-h-24" resetKey={recordingDraft.recorded}>
        <pre className="whitespace-pre-wrap break-all font-mono">{recordingDraft.recorded}</pre>
      </ScrollableReadingRegion>
      <div className="flex flex-wrap gap-2">
        <Button size="xs" onClick={() => { edit(); recordingOwner.decide(recordingDraft.visit, true); }}>{zh ? '使用录制步骤' : 'Use recorded steps'}</Button>
        <Button size="xs" onClick={() => { edit(); recordingOwner.decide(recordingDraft.visit, false); }}>{zh ? '保留手动步骤' : 'Keep manual steps'}</Button>
      </div>
    </div>}
    {recordingDraft && recordingConflict && <div className="space-y-2">
      <p role="alert">{zh ? '保存的命令宏已更改或不存在。请另存为新宏或舍弃此草稿。' : 'The saved macro changed or no longer exists. Save as a new macro or discard this draft.'}</p>
      {!recording && <Button size="xs" disabled={busy} onClick={() => { edit(); recordingOwner.saveAsNew(recordingDraft.visit); }}>{zh ? '另存为新宏' : 'Save as new macro'}</Button>}
    </div>}
    <div className="flex flex-wrap gap-2"><ActionButton size="xs" label={t('common.save')} tooltip={false} disabled={!name.trim() || recording || recordingNeedsDecision || recordingConflict}
      aria-disabled={busy || undefined} aria-busy={busy || undefined} onClick={() => void saveDraft()}>{t('common.save')}</ActionButton>
      {recordingDraft && !recording && <Button size="xs" disabled={busy} onClick={() => load(selected)}>{zh ? '舍弃录制草稿' : 'Discard recording draft'}</Button>}
      {id && macros.some(m => m.id === id) && <>
        <Button size="xs" disabled={recording || busy || lockedTarget} onClick={() => bind({ id: 'macro-key.' + id, commandId: RUN_KEYMAP_MACRO_COMMAND_ID, combo: '', scope: 'global', args: { id } })}>{zh ? '绑定快捷键' : 'Assign shortcut'}</Button>
        <ActionButton size="xs" label={runLabel} disabled={Boolean(active) || recording || busy}
          onClick={() => { const macro = macros.find(m => m.id === id); if (macro) void run(macro); }}>{runLabel}</ActionButton>
      </>}
      {active && <Button size="xs" onClick={() => abort.current?.abort()}>{t('common.cancel')}</Button>}
    </div>
    {(notice || recordingNotice) && <p role={saveError || recordingDraft?.notice === 'failed' ? 'alert' : 'status'}>{notice || recordingNotice}</p>}
  </div>;
  return embedded ? content : <details className="space-y-2 rounded-lg border border-[var(--border-subtle)] p-3 text-xs">
    <summary className="cursor-pointer font-medium">{t('kb.macro')}{recording ? ' ●' : ''}</summary>{content}
  </details>;
}
