import { compactFieldClassName } from '../../components/ui/Input';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronRight, Plus, X } from 'lucide-react';
import { isKeymapJson, type KeymapBinding, type KeymapJson } from '@orkeva/shared';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { fixedBindingEditorConfirmation } from '../../components/ui/fixed-editor-shortcut';
import { useI18n } from '../../subsystems/i18n';
import { FILE_PICKER_SCOPE, isFilePickerShortcut } from '../../subsystems/keybindings/file-picker-shortcut-definitions';
import { canonicalGestureExpression, parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { isDefinitelySystemReserved } from '../../subsystems/keybindings/candidate-selection';
import { macroBindingId } from '../../subsystems/keybindings/macro-presentation';
import { KEYBINDING_DEFINITIONS } from '../../subsystems/keybindings/registry';
import { shortcutPlatform } from '../../subsystems/keybindings/runtime';
import { bindingComboForPlatform, editBindingCombo } from '../../subsystems/keybindings/keymap';
import { suspendWorkbenchShortcutInput } from '../../subsystems/keybindings/recording';
import { ShortcutCaptureField } from './ShortcutCaptureField';
import { bindingOverlaps, validCondition } from './keybinding-settings-model';

const MAX_STROKES = 8;
const specialKeys = ['Enter', 'Escape', 'Tab', 'Space', 'Backspace', 'Delete'] as const;

export function shortcutEditorSteps(combo: string): string[] {
  const rule = parseGestureExpression(combo);
  if (!rule) return [combo];
  if (rule.kind === 'sequence') return rule.steps.map(step => step.canonical);
  return [rule.canonical];
}

export function shortcutEditorExpression(steps: readonly string[]): string | null {
  if (!steps.length || steps.some(step => !step)) return null;
  return canonicalGestureExpression(steps.length === 1 ? steps[0]! : 'Seq:' + steps.join('>>'));
}

/** Fixed host scopes are enforced on save, including when editing imported rules. */
export function shortcutEditorScope(commandId: string, scope: string): string {
  return isFilePickerShortcut(commandId) ? FILE_PICKER_SCOPE : scope.trim();
}

interface BindingEditorProps {
  initial: KeymapBinding;
  commandLabel?: string;
  commandGroup?: string;
  bindingGroup?: (binding: KeymapBinding) => string | undefined;
  bindingLabel?: (binding: KeymapBinding) => string;
  canReplace?: (id: string) => boolean;
  siblings: readonly KeymapBinding[];
  interval: number;
  onSave: (binding: KeymapBinding, disableIds: string[]) => Promise<boolean>;
  onClose: () => void;
}
export function BindingEditor({
  initial, commandLabel, commandGroup, bindingLabel, bindingGroup, canReplace, siblings, interval, onSave, onClose,
}: BindingEditorProps) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const pickerCommand = isFilePickerShortcut(initial.commandId);
  const title = zh ? '键盘快捷键' : 'Keyboard Shortcut';
  const nameFor = (binding: KeymapBinding) => {
    const catalogName = bindingLabel?.(binding);
    const builtin = KEYBINDING_DEFINITIONS.find(def => def.id === binding.commandId);
    if (catalogName && catalogName !== binding.commandId) return catalogName;
    if (builtin) return t(builtin.labelKey);
    const suffix = binding.commandId.split(/[./:]/).at(-1);
    return suffix?.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ')
      .replace(/^[a-z]/, char => char.toUpperCase()) || (zh ? '未命名操作' : 'Unnamed action');
  };
  const groupFor = (binding: KeymapBinding) => {
    const catalogGroup = bindingGroup?.(binding);
    if (catalogGroup) return catalogGroup;
    if (binding.scope === 'canvas') return t('keybinding.scope.canvas');
    if (binding.scope === 'settings') return t('keybinding.scope.settings');
    if (isFilePickerShortcut(binding.commandId) || binding.scope === FILE_PICKER_SCOPE) return t('keybinding.scope.filePicker');
    if (binding.scope === 'global') return t('keybinding.scope.global');
    return zh ? '其他操作' : 'Other Actions';
  };
  const opener = useRef(typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const captureFields = useRef<(HTMLButtonElement | null)[]>([]);
  const pendingFocus = useRef<number | null>(null);
  const specialButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const picker = useRef<HTMLDivElement>(null);
  const pickerId = useId();
  const footer = useRef<HTMLElement>(null);
  const hiddenTail = useRef<string[]>([]);
  const platform = shortcutPlatform();
  const initialGesture = bindingComboForPlatform(initial, platform);
  const [steps, setSteps] = useState(() => shortcutEditorSteps(initialGesture));
  const [raw, setRaw] = useState<string>();
  const [when, setWhen] = useState(initial.when ?? '');
  const [scope, setScope] = useState(initial.scope);
  const [priority, setPriority] = useState(String(initial.priority ?? 0));
  const [args, setArgs] = useState(initial.args === undefined ? '' : JSON.stringify(initial.args, null, 2));
  const [typing, setTyping] = useState(Boolean(initial.allowWhileTyping));
  const [modal, setModal] = useState(Boolean(initial.allowWithModal));
  const [physical, setPhysical] = useState(false);
  const [special, setSpecial] = useState<number | null>(null);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [acceptingField, setAcceptingField] = useState<number | null>(null);
  const savingRequest = useRef(false);
  const mounted = useRef(false);
  const [failed, setFailed] = useState(false);

  const fromRaw = raw === undefined ? undefined : canonicalGestureExpression(raw.trim());
  const visibleSteps = fromRaw ? shortcutEditorSteps(fromRaw) : steps;
  const ready = raw !== undefined ? fromRaw || null : shortcutEditorExpression(steps);
  const displayExpression = raw ?? (steps.length === 1 ? steps[0] : 'Seq:' + steps.join('>>')) ?? '';
  // An existing binding may be intentionally unbound here and still active elsewhere.
  // Metadata remains editable without creating a new shortcut on this platform.
  const canPreserveBlank = initialGesture === '' && displayExpression === '' &&
    (Boolean(initial.combo) || Object.values(initial.platformCombos ?? {}).some(Boolean));
  const canSave = ready !== null || canPreserveBlank;
  const proposedScope = shortcutEditorScope(initial.commandId, scope);
  const validScope = /^[A-Za-z_][A-Za-z0-9._-]{0,119}$/.test(proposedScope);
  const numericPriority = Number(priority);
  const validPriority = /^-?\d+$/.test(priority) && Number.isInteger(numericPriority) && Math.abs(numericPriority) <= 1000;
  let parsedArgs: KeymapJson | undefined;
  let validArgs = true;
  if (args.trim()) {
    try {
      const parsed: unknown = JSON.parse(args);
      if (isKeymapJson(parsed)) parsedArgs = parsed;
      else validArgs = false;
    } catch { validArgs = false; }
  }
  const error = raw?.trim() && !ready ? t('kb.invalidGesture') :
    !validScope ? t('kb.invalidScope') : !validPriority ? t('kb.invalidPriority') :
    !validCondition(when.trim()) ? t('kb.invalidWhen') : !validArgs ?
      (zh ? '参数必须是有效的 JSON。' : 'Arguments must be valid JSON.') : undefined;
  const reserved = Boolean(ready && isDefinitelySystemReserved(ready));
  const proposed: KeymapBinding = {
    ...editBindingCombo(initial, platform, ready ?? ''),
    when: when.trim() || undefined,
    scope: proposedScope,
    priority: numericPriority,
    args: parsedArgs,
    allowWhileTyping: typing,
    allowWithModal: pickerCommand || modal,
  };
  const overlaps = ready && !error ? bindingOverlaps({ ...proposed, combo: ready }, siblings) : [];
  const exact = overlaps.filter(hit => hit.type === 'exact');
  const hasAssignedShortcut = overlaps.some(hit => hit.type === 'exact' || hit.type === 'conditional');
  const replaceable = exact.every(hit => canReplace?.(hit.id) ?? true) ? exact.map(hit => hit.id) : [];
  const firstStroke = visibleSteps[0] ? parseGestureExpression(visibleSteps[0]) : null;
  const secondEnabled = visibleSteps.length > 1;
  const canEnableSecond = (!visibleSteps[0] || firstStroke?.kind === 'down');
  const canAdd = visibleSteps.length < MAX_STROKES && visibleSteps.every(Boolean) && firstStroke?.kind === 'down';

  // This modal isolates workbench commands even while the fields are only previews.
  useLayoutEffect(suspendWorkbenchShortcutInput, []);
  useLayoutEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const field = captureFields.current[pendingFocus.current];
    if (field) field.focus({ preventScroll: true });
    pendingFocus.current = null;
  });

  useLayoutEffect(() => {
    if (special !== null) picker.current?.querySelector('button')?.focus({ preventScroll: true });
  }, [special]);

  const dismiss = () => { if (!savingRequest.current) onClose(); };
  const close = () => {
    if (savingRequest.current) return;
    if (special !== null) {
      setSpecial(null);
      specialButtons.current[special]?.focus({ preventScroll: true });
      return;
    }
    dismiss();
  };
  const change = (index: number, value: string) => {
    if (savingRequest.current) return;
    setFailed(false);
    const next = visibleSteps.map((step, i) => i === index ? value : step);
    setRaw(undefined);
    setSteps(next);
  };
  const toggleSecond = () => {
    if (savingRequest.current) return;
    setSpecial(null);
    setFailed(false);
    setRaw(undefined);
    if (secondEnabled) {
      hiddenTail.current = visibleSteps.slice(1);
      setSteps([visibleSteps[0] ?? '']);
      return;
    }
    if (!canEnableSecond) return;
    pendingFocus.current = 1;
    setSteps([visibleSteps[0] ?? '', ...(hiddenTail.current.length ? hiddenTail.current : [''])]);
  };
  const addStroke = () => {
    if (!canAdd) return;
    pendingFocus.current = visibleSteps.length;
    setRaw(undefined);
    setSteps([...visibleSteps, '']);
    setSpecial(null);
  };
  const removeStroke = (index: number) => {
    const next = visibleSteps.filter((_step, i) => i !== index);
    setSpecial(null);
    pendingFocus.current = Math.max(0, index - 1);
    setRaw(undefined);
    setSteps(next.length ? next : ['']);
  };
  const save = async (disableIds: string[] = []) => {
    if (!canSave || error || reserved || savingRequest.current) return;
    savingRequest.current = true;
    setSaving(true);
    setFailed(false);
    try {
      const accepted = await onSave(proposed, disableIds);
      if (!mounted.current) return;
      if (accepted) onClose();
      else setFailed(true);
    } catch { if (mounted.current) setFailed(true); }
    finally {
      savingRequest.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  const firstLabel = zh ? '第一次按下' : 'First stroke';
  const secondLabel = zh ? '第二次按下' : 'Second stroke';
  const accept = () => {
    if (error || reserved) return;
    if (!canSave) {
      const missing = visibleSteps.findIndex(step => !step);
      if (missing >= 0) captureFields.current[missing]?.focus({ preventScroll: true });
      return;
    }
    // Enter does not replace a conflict or implicitly choose Keep both.
    if (exact.length) footer.current?.querySelector<HTMLElement>('[data-shortcut-keep]')?.focus();
    else void save();
  };
  const renderStroke = (index: number, label: string, enabled = true) => {
    const expanded = special === index;
    const pickerLabel = zh ? label + '的特殊键' : 'Special keys for ' + label.toLowerCase();
    return (
      <div className="min-w-0">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_2rem] gap-1">
          {enabled ? <ShortcutCaptureField ref={element => { captureFields.current[index] = element; }}
            label={label} value={visibleSteps[index] ?? ''} interval={interval} disabled={saving}
            physical={physical} allowRepeat={index === 0 && !secondEnabled} showStatus
            onAcceptAvailableChange={available => setAcceptingField(current => available ? index : current === index ? null : current)}
            onCapture={value => change(index, value)} onAccept={accept} onCancel={close} /> :
            <div aria-hidden="true" className="min-h-8 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)] opacity-50" />}
          <IconButton ref={element => { specialButtons.current[index] = element; }} size="auto"
            disabled={!enabled || saving} label={pickerLabel} icon={<Plus size={14} />}
            aria-expanded={expanded} aria-controls={expanded ? pickerId : undefined}
            onClick={() => setSpecial(previous => previous === index ? null : index)}
            className="min-h-8 border border-[var(--border-default)] bg-[var(--bg-input)]"
          />
        </div>
        {expanded && <div ref={picker} id={pickerId} role="group" aria-label={pickerLabel}
          onBlur={event => {
            if (!event.currentTarget.contains(event.relatedTarget) && event.relatedTarget !== specialButtons.current[index]) setSpecial(null);
          }}
          className="ml-auto mt-1 grid w-fit grid-cols-3 gap-0.5 rounded-md border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-dropdown)]">
          {specialKeys.map(key => <Button variant="plain" type="button" key={key}
            onClick={() => {
              pendingFocus.current = index;
              change(index, key);
              setSpecial(null);
            }}
            className="cursor-pointer rounded px-2 py-1 text-left text-ui-12px text-[var(--text-primary)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]">
            {key === 'Escape' ? 'Esc' : key}
          </Button>)}
        </div>}
      </div>
    );
  };

  return (
    <Dialog open onClose={dismiss} onEscape={close} ariaLabel={title} closeLabel={t('common.close')}
      nested dismissDisabled={saving} returnFocus={opener.current} title={title} maxWidthClass="max-w-[460px]">
      <div className="max-h-[calc(100dvh-9.5rem)] overflow-y-auto px-5 py-3.5">
        <p tabIndex={-1} data-dialog-initial-focus className="mb-3 flex min-w-0 flex-wrap items-baseline gap-x-1 text-ui-12px outline-none">
          <span className={'font-medium text-[var(--text-primary)]' +
            (macroBindingId(initial) !== undefined ? ' min-w-0 [overflow-wrap:anywhere]' : '')}>
            {commandLabel && commandLabel !== initial.commandId ? commandLabel : nameFor(initial)}
          </span>
          <span className="text-[var(--text-muted)]">{zh ? '在 ' + (commandGroup || groupFor(initial)) + ' 中' : 'in ' + (commandGroup || groupFor(initial))}</span>
        </p>
        <fieldset disabled={saving} className="min-w-0 border-0 p-0">
        <div className="space-y-2">
          {renderStroke(0, firstLabel)}
          <div className="grid grid-cols-[auto_minmax(0,1fr)] items-start gap-3">
            <label className="inline-flex h-8 items-center gap-1.5 whitespace-nowrap text-ui-12px text-[var(--text-primary)] has-[:disabled]:opacity-50">
              <input type="checkbox" className="accent-[var(--accent)]"
                title={zh ? '两段分别录制；同一段内快速重复按键会成为连击。' : 'Record two separate strokes; rapid repeats in a single-stroke shortcut form a tap gesture.'}
                checked={secondEnabled} disabled={saving || (!secondEnabled && !canEnableSecond)}
                onChange={toggleSecond} />
              {secondLabel}
            </label>
            {renderStroke(1, secondLabel, secondEnabled)}
          </div>
        </div>
        {reserved && <div role="status" className="mt-3 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/6 px-2.5 py-2 text-ui-12px text-amber-700 dark:text-amber-300">
          <AlertTriangle size={14} aria-hidden />{zh ? '系统保留此组合键。' : 'This shortcut is reserved by the system.'}
        </div>}
        {overlaps.length > 0 && <section aria-live="polite" className="mt-3 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-input)]/35 px-2.5 py-2">
          <h3 className="flex items-center gap-1.5 text-ui-12px font-medium text-[var(--text-primary)]">
            <AlertTriangle size={13} className="text-amber-600 dark:text-amber-400" aria-hidden="true" />
            {hasAssignedShortcut ? (zh ? '已分配给：' : 'Already assigned to:') : (zh ? '可能冲突：' : 'Potential conflicts:')}
          </h3>
          <ul className="mt-1 max-h-24 space-y-0.5 overflow-y-auto pl-[19px]">
            {overlaps.map(hit => {
              const binding = siblings.find(row => row.id === hit.id);
              if (!binding) return null;
              const group = groupFor(binding);
              const relation = hit.type === 'exact' ? null : hit.type === 'layout' ?
                (zh ? '可能的布局冲突' : 'Possible layout conflict') :
                t(hit.type === 'prefix' ? 'kb.conflictPrefix' : hit.type === 'order' ? 'kb.conflictOrder' :
                  hit.type === 'phase' ? 'kb.conflictPhase' : hit.type === 'release' ? 'kb.conflictRelease' : 'kb.conflictConditional');
              return <li key={hit.id} className="flex min-w-0 flex-wrap items-baseline gap-x-1.5 text-ui-11-5px leading-4.5">
                <span className="text-[var(--text-primary)]">{nameFor(binding)}</span>
                <span className="text-[var(--text-muted)]">{group}</span>
                {relation && <span className="text-[var(--text-muted)]">· {relation}</span>}
              </li>;
            })}
          </ul>
        </section>}
        {(error || failed) && <p role="alert" className="mt-3 text-ui-12px text-rose-500">{error || t('kb.saveFailed')}</p>}
        <div className="mt-3 border-t border-[var(--border-subtle)] pt-2">
          <ActionButton label={zh ? '高级' : 'Advanced'} icon={<ChevronRight size={13} aria-hidden className={showAdvanced ? 'rotate-90' : ''} />} variant="plain" type="button" aria-expanded={showAdvanced} onClick={() => setShowAdvanced(open => !open)}
            className="inline-flex items-center gap-1.5 rounded text-ui-11-5px text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
            {zh ? '高级' : 'Advanced'}{!showAdvanced && visibleSteps.length > 2 && <span className="text-[var(--text-muted)]">· +{visibleSteps.length - 2}</span>}
          </ActionButton>
          {showAdvanced && <div className="mt-3 space-y-3 text-ui-12px">
            <div className="space-y-2">
              {visibleSteps.slice(2).map((_step, index) => (
                <div key={index + 2} className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-2">
                  <span className="pt-2 text-[var(--text-muted)]">{index + 3}</span>
                  {renderStroke(index + 2, zh ? '第 ' + (index + 3) + ' 段' : 'Stroke ' + (index + 3))}
                  <IconButton size="auto" icon={<X size={13} />} onClick={() => removeStroke(index + 2)}
                    label={zh ? '移除第 ' + (index + 3) + ' 段' : 'Remove stroke ' + (index + 3)}
                    className="h-6 px-2" />
                </div>
              ))}
              {visibleSteps.length >= 2 && visibleSteps.length < MAX_STROKES && <ActionButton label={zh ? '添加后续按键' : 'Add another stroke'} icon={<Plus size={13} aria-hidden="true" />} size="xs" variant="ghost" disabled={!canAdd} onClick={addStroke} />}
            </div>
            <label className="grid gap-1">{t('kb.combo')}
              <input className={compactFieldClassName('font-mono')} value={displayExpression} maxLength={256} title={t('kb.grammar')}
                onChange={e => { setRaw(e.target.value); setFailed(false); }} placeholder="Hold:500:Space" />
            </label>
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-ui-11-5px">
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={physical} onChange={e => setPhysical(e.target.checked)} />{zh ? '物理键位' : 'Physical key codes'}</label>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
              <label className="grid gap-1">{t('kb.scope')}<input className={compactFieldClassName()} value={pickerCommand ? proposedScope : scope}
                readOnly={pickerCommand} title={pickerCommand ? t('kb.filePickerFixedScope') : undefined}
                onChange={pickerCommand ? undefined : e => setScope(e.target.value)} maxLength={120} /></label>
              <label className="grid gap-1">{t('kb.priority')}<input className={compactFieldClassName()} type="number" value={priority} min="-1000" max="1000" onChange={e => setPriority(e.target.value)} /></label>
            </div>
            <label className="grid gap-1">{t('kb.when')}
              <input className={compactFieldClassName('font-mono')} value={when} maxLength={512} onChange={e => setWhen(e.target.value)} placeholder="canvasFocus && !editorFocus" />
            </label>
            <label className="grid gap-1">{zh ? '参数（JSON）' : 'Arguments (JSON)'}
              <textarea className={compactFieldClassName('min-h-14 font-mono')} maxLength={8192} value={args} onChange={e => setArgs(e.target.value)} />
            </label>
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-ui-11-5px">
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={typing} onChange={e => setTyping(e.target.checked)} />{zh ? '编辑文本时允许' : 'Allow while typing'}</label>
              {!pickerCommand && <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={modal} onChange={e => setModal(e.target.checked)} />{zh ? '对话框中允许' : 'Allow in dialogs'}</label>}
            </div>
          </div>}
        </div>
        </fieldset>
      </div>
      {saving && <span role="status" className="sr-only">{t('common.saving')}</span>}
      <footer ref={footer} className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/35 px-5 py-3">
        <Button variant="ghost" onClick={dismiss} disabled={saving}>{t('common.cancel')}</Button>
        {replaceable.length > 0 && <Button disabled={saving || reserved} onClick={() => void save(replaceable)} title={t('kb.conflictReplace')}>
          {zh ? '替换已有绑定' : 'Replace existing'}
        </Button>}
        <ActionButton label={saving ? (zh ? '保存中' : 'Saving…') : exact.length ? (zh ? '同时保留' : 'Keep both') : (zh ? '确定' : 'OK')}
          variant="primary" data-shortcut-keep={exact.length > 0 ? "" : undefined}
          className="relative" fixedShortcut={acceptingField !== null && !exact.length && !saving ? fixedBindingEditorConfirmation : undefined}
          hintMode="always" hintPlacement="above-end" hintVariant="compact"
          disabled={!canSave || Boolean(error) || reserved || saving} onClick={() => void save()}>
          {saving ? (zh ? '保存中' : 'Saving…') : exact.length ? (zh ? '同时保留' : 'Keep both') : (zh ? '确定' : 'OK')}
        </ActionButton>
      </footer>
    </Dialog>
  );
}
