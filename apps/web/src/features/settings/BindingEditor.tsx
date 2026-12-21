import { useLayoutEffect, useRef, useState } from 'react';
import { AlertTriangle, ChevronRight, CornerDownLeft, Keyboard, Plus, X } from 'lucide-react';
import { isKeymapJson, type KeymapBinding, type KeymapJson } from '@orkeva/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { Kbd } from '../../components/ui/Kbd';
import { useI18n } from '../../subsystems/i18n';
import { canonicalGestureExpression, parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { isDefinitelySystemReserved } from '../../subsystems/keybindings/candidate-selection';
import { KEYBINDING_DEFINITIONS } from '../../subsystems/keybindings/registry';
import { shortcutPlatform } from '../../subsystems/keybindings/runtime';
import { ShortcutCaptureField } from './ShortcutCaptureField';
import { bindingOverlaps, validCondition } from './keybinding-settings-model';

export const kbInput = 'min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent-soft)]';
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

interface BindingEditorProps {
  initial: KeymapBinding;
  commandLabel?: string;
  bindingLabel?: (binding: KeymapBinding) => string;
  canReplace?: (id: string) => boolean;
  siblings: readonly KeymapBinding[];
  interval: number;
  onSave: (binding: KeymapBinding, disableIds: string[]) => Promise<boolean>;
  onClose: () => void;
}
export function BindingEditor({
  initial, commandLabel, bindingLabel, canReplace, siblings, interval, onSave, onClose,
}: BindingEditorProps) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const title = initial.combo ? (zh ? '更改快捷键' : 'Change shortcut') : (zh ? '添加快捷键' : 'Add shortcut');
  const nameFor = (binding: KeymapBinding) => {
    const builtin = KEYBINDING_DEFINITIONS.find(def => def.id === binding.commandId);
    return bindingLabel?.(binding) ?? (builtin ? t(builtin.labelKey) : binding.commandId);
  };
  const opener = useRef(typeof document !== 'undefined' && document.activeElement instanceof HTMLElement ? document.activeElement : null);
  const captureFields = useRef<(HTMLDivElement | null)[]>([]);
  const pendingFocus = useRef<number | null>(null);
  const specialButton = useRef<HTMLButtonElement>(null);
  const footer = useRef<HTMLElement>(null);
  const [focusedSlot, setFocusedSlot] = useState(0);
  const [steps, setSteps] = useState(() => shortcutEditorSteps(initial.combo));
  const [raw, setRaw] = useState<string>();
  const [when, setWhen] = useState(initial.when ?? '');
  const [scope, setScope] = useState(initial.scope);
  const [priority, setPriority] = useState(String(initial.priority ?? 0));
  const [args, setArgs] = useState(initial.args === undefined ? '' : JSON.stringify(initial.args, null, 2));
  const [typing, setTyping] = useState(Boolean(initial.allowWhileTyping));
  const [modal, setModal] = useState(Boolean(initial.allowWithModal));
  const [physical, setPhysical] = useState(false);
  const [tap, setTap] = useState(false);
  const [special, setSpecial] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const savingRequest = useRef(false);
  const [failed, setFailed] = useState(false);

  const fromRaw = raw === undefined ? undefined : canonicalGestureExpression(raw.trim());
  const visibleSteps = fromRaw ? shortcutEditorSteps(fromRaw) : steps;
  const ready = raw !== undefined ? fromRaw || null : shortcutEditorExpression(steps);
  const displayExpression = raw ?? (steps.length === 1 ? steps[0] : 'Seq:' + steps.join('>>')) ?? '';
  const validScope = /^[A-Za-z_][A-Za-z0-9._-]{0,119}$/.test(scope.trim());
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
    ...initial,
    combo: ready ?? '',
    when: when.trim() || undefined,
    scope: scope.trim(),
    priority: numericPriority,
    args: parsedArgs,
    allowWhileTyping: typing,
    allowWithModal: modal,
    platformCombos: initial.platformCombos?.[shortcutPlatform()] ?
      { ...initial.platformCombos, [shortcutPlatform()]: ready ?? '' } : initial.platformCombos,
  };
  const overlaps = ready && !error ? bindingOverlaps(proposed, siblings) : [];
  const exact = overlaps.filter(hit => hit.type === 'exact');
  const replaceable = exact.filter(hit => canReplace?.(hit.id) ?? true).map(hit => hit.id);
  const firstStroke = visibleSteps[0] ? parseGestureExpression(visibleSteps[0]) : null;
  const canAdd = visibleSteps.length < MAX_STROKES && visibleSteps.every(Boolean) && firstStroke?.kind === 'down' && !tap;

  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const field = captureFields.current[pendingFocus.current];
    if (field) field.focus({ preventScroll: true });
    pendingFocus.current = null;
  });

  const close = () => {
    if (savingRequest.current) return;
    if (special) {
      setSpecial(false);
      specialButton.current?.focus({ preventScroll: true });
      return;
    }
    onClose();
  };
  const change = (index: number, value: string) => {
    if (savingRequest.current) return;
    setFailed(false);
    const next = visibleSteps.map((step, i) => i === index ? value : step);
    setRaw(undefined);
    setSteps(next);
  };
  const addStroke = () => {
    if (!canAdd) return;
    pendingFocus.current = visibleSteps.length;
    setRaw(undefined);
    setSteps([...visibleSteps, '']);
    setSpecial(false);
  };
  const removeStroke = (index: number) => {
    const next = visibleSteps.filter((_step, i) => i !== index);
    pendingFocus.current = Math.max(0, index - 1);
    setRaw(undefined);
    setSteps(next.length ? next : ['']);
  };
  const save = async (disableIds: string[] = []) => {
    if (!ready || error || reserved || savingRequest.current) return;
    savingRequest.current = true;
    setSaving(true);
    setFailed(false);
    try {
      if (await onSave(proposed, disableIds)) onClose();
      else setFailed(true);
    } catch { setFailed(true); }
    finally {
      savingRequest.current = false;
      setSaving(false);
    }
  };

  return (
    <Dialog open onClose={close} onEscape={close} ariaLabel={title} closeLabel={t('common.close')}
      nested trapFocus returnFocus={opener.current} title={title} description={commandLabel ?? nameFor(initial)}
      maxWidthClass="max-w-[480px]">
      <div className="max-h-[calc(100dvh-9.5rem)] overflow-y-auto px-5 py-4">
        <div className="flex flex-col gap-2">
          {visibleSteps.map((step, index) => (
            <div key={index} className="flex min-w-0 items-center gap-2">
              {visibleSteps.length > 1 && <span aria-hidden="true" className="grid h-5 w-5 shrink-0 place-items-center rounded border border-[var(--border-subtle)] text-[10px] tabular-nums text-[var(--text-muted)]">{index + 1}</span>}
              <div className="min-w-0 flex-1" onFocus={() => setFocusedSlot(index)}>
                <ShortcutCaptureField ref={element => { captureFields.current[index] = element; }}
                  label={visibleSteps.length > 1 ? (zh ? '第 ' + (index + 1) + ' 段' : 'Stroke ' + (index + 1)) : t('kb.record')}
                  value={step} autoFocus={index === 0} physical={physical} tap={tap && visibleSteps.length === 1} interval={interval}
                  placeholder={t('settings.pressKeys')} onCapture={value => change(index, value)}
                  onAccept={() => {
                    // An exact conflict requires the user to choose a policy explicitly.
                    if (exact.length) footer.current?.querySelector<HTMLElement>('[data-shortcut-keep]')?.focus();
                    else void save();
                  }} onCancel={close} />
              </div>
              {visibleSteps.length > 1 && <Button variant="ghost" size="xs" onClick={() => removeStroke(index)}
                aria-label={zh ? '移除第 ' + (index + 1) + ' 段' : 'Remove stroke ' + (index + 1)}><X size={13} /></Button>}
            </div>
          ))}
        </div>
        <div className="relative mt-2 flex flex-wrap items-center gap-1">
          {visibleSteps.length < MAX_STROKES && <Button size="xs" variant="ghost" disabled={!canAdd} onClick={addStroke}>
            <Plus size={13} aria-hidden />{zh ? '添加一段' : 'Add stroke'}
          </Button>}
          <div className="relative">
            <button ref={specialButton} type="button" aria-expanded={special} onClick={() => setSpecial(open => !open)}
              className="inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[11px] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
              <Keyboard size={13} aria-hidden />{zh ? '特殊键' : 'Special keys'}
            </button>
            {special && <div role="group" aria-label={zh ? '选择特殊键' : 'Choose a special key'}
              className="absolute top-full left-0 z-10 mt-1 grid min-w-28 gap-0.5 rounded-lg border border-[var(--border-default)] bg-[var(--bg-panel)] p-1 shadow-[var(--shadow-dropdown)]">
              {specialKeys.map(key => <button type="button" key={key} className="cursor-pointer rounded-md px-2 py-1 text-left text-[12px] hover:bg-[var(--bg-hover)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
                onClick={() => {
                  const index = Math.min(focusedSlot, visibleSteps.length - 1);
                  pendingFocus.current = index;
                  change(index, key);
                  setSpecial(false);
                }}>{key === 'Escape' ? 'Esc' : key}</button>)}
            </div>}
          </div>
        </div>
        {reserved && <div role="status" className="mt-3 flex items-center gap-2 rounded-md border border-amber-500/30 bg-amber-500/6 px-2.5 py-2 text-[12px] text-amber-700 dark:text-amber-300">
          <AlertTriangle size={14} aria-hidden />{zh ? '系统保留此组合键。' : 'This shortcut is reserved by the system.'}
        </div>}
        {overlaps.length > 0 && <div className="mt-3 rounded-md border border-amber-500/28 bg-amber-500/6 px-2.5 py-2 text-[12px]" aria-live="polite">
          <div className="flex items-center gap-2 font-medium text-amber-700 dark:text-amber-300"><AlertTriangle size={14} aria-hidden />
            {zh ? '已有相关绑定' : 'Existing bindings'}
          </div>
          <ul className="mt-1 max-h-24 overflow-y-auto pl-[22px] text-[11.5px] text-[var(--text-secondary)]">
            {overlaps.map(hit => {
              const binding = siblings.find(row => row.id === hit.id);
              const relation = hit.type === 'layout' ? (zh ? '可能的布局冲突' : 'Possible layout conflict') :
                t(hit.type === 'exact' ? 'kb.conflictExact' : hit.type === 'prefix' ? 'kb.conflictPrefix' : 'kb.conflictConditional');
              return <li key={hit.id} className="leading-5"><span>{binding ? nameFor(binding) : hit.id}</span><span className="text-[var(--text-muted)]"> · {relation}</span></li>;
            })}
          </ul>
        </div>}
        {(error || failed) && <p role="alert" className="mt-3 text-[12px] text-rose-500">{error || t('kb.saveFailed')}</p>}
        <div className="mt-3 border-t border-[var(--border-subtle)] pt-2">
          <button type="button" aria-expanded={showAdvanced} onClick={() => setShowAdvanced(open => !open)}
            className="inline-flex items-center gap-1.5 rounded text-[11.5px] text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:ring-2 focus-visible:ring-[var(--accent)]">
            <ChevronRight size={13} aria-hidden className={showAdvanced ? 'rotate-90' : ''} />{zh ? '高级' : 'Advanced'}
          </button>
          {showAdvanced && <div className="mt-3 space-y-3 text-[12px]">
            <label className="grid gap-1">{t('kb.combo')}
              <input className={kbInput + ' font-mono'} value={displayExpression} maxLength={256} title={t('kb.grammar')}
                onChange={e => { setRaw(e.target.value); setFailed(false); }} placeholder="Hold:500:Space" />
            </label>
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-[11.5px]">
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={physical} onChange={e => setPhysical(e.target.checked)} />{zh ? '物理键位' : 'Physical key codes'}</label>
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={tap} disabled={visibleSteps.length > 1} onChange={e => setTap(e.target.checked)} />{zh ? '录入连击' : 'Record repeated taps'}</label>
            </div>
            <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2">
              <label className="grid gap-1">{t('kb.scope')}<input className={kbInput} value={scope} onChange={e => setScope(e.target.value)} maxLength={120} /></label>
              <label className="grid gap-1">{t('kb.priority')}<input className={kbInput} type="number" value={priority} min="-1000" max="1000" onChange={e => setPriority(e.target.value)} /></label>
            </div>
            <label className="grid gap-1">{t('kb.when')}
              <input className={kbInput + ' font-mono'} value={when} maxLength={512} onChange={e => setWhen(e.target.value)} placeholder="canvasFocus && !editorFocus" />
            </label>
            <label className="grid gap-1">{zh ? '参数（JSON）' : 'Arguments (JSON)'}
              <textarea className={kbInput + ' min-h-14 font-mono'} maxLength={8192} value={args} onChange={e => setArgs(e.target.value)} />
            </label>
            <div className="flex flex-wrap gap-x-4 gap-y-2 text-[11.5px]">
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={typing} onChange={e => setTyping(e.target.checked)} />{zh ? '编辑文本时允许' : 'Allow while typing'}</label>
              <label className="inline-flex items-center gap-1.5"><input type="checkbox" checked={modal} onChange={e => setModal(e.target.checked)} />{zh ? '对话框中允许' : 'Allow in dialogs'}</label>
            </div>
          </div>}
        </div>
      </div>
      <footer ref={footer} className="flex flex-wrap items-center justify-end gap-2 border-t border-[var(--border-subtle)] bg-[var(--bg-app)]/35 px-5 py-3">
        <Button variant="ghost" onClick={onClose} disabled={saving}>{t('common.cancel')}</Button>
        {replaceable.length > 0 && <Button disabled={saving || reserved} onClick={() => void save(replaceable)} title={t('kb.conflictReplace')}>
          {zh ? '替换已有绑定' : 'Replace existing'}
        </Button>}
        <Button variant="primary" data-shortcut-keep={exact.length > 0 ? "" : undefined} disabled={!ready || Boolean(error) || reserved || saving} onClick={() => void save()}>
          {!saving && !exact.length && <span aria-hidden="true" className="hidden opacity-65 sm:inline-flex"><Kbd><CornerDownLeft size={9} /></Kbd></span>}
          {saving ? (zh ? '保存中' : 'Saving…') : exact.length ? (zh ? '同时保留' : 'Keep both') : t('common.save')}
        </Button>
      </footer>
    </Dialog>
  );
}
