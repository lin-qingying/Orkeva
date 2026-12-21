import { useState } from 'react';
import { isKeymapJson, type KeymapBinding, type KeymapJson } from '@orkeva/shared';
import { Button } from '../../components/ui/Button';
import { useI18n } from '../../subsystems/i18n';
import { canonicalGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { isDefinitelySystemReserved } from '../../subsystems/keybindings/candidate-selection';
import { shortcutPlatform } from '../../subsystems/keybindings/runtime';
import { BindingCaptureButton } from './BindingCaptureButton';
import { bindingOverlaps, validCondition } from './keybinding-settings-model';

export const kbInput = 'min-w-0 rounded-md border border-[var(--border-default)] bg-[var(--bg-input)] px-2 py-1 text-[12px] text-[var(--text-primary)]';
export function BindingEditor({ initial, siblings, interval, onSave, onClose }: {
  initial: KeymapBinding; siblings: readonly KeymapBinding[]; interval: number;
  onSave: (binding: KeymapBinding, disableIds: string[]) => Promise<boolean>; onClose: () => void;
}) {
  const { t, locale } = useI18n();
  const zh = locale === 'zh-CN';
  const [combo, setCombo] = useState(initial.combo);
  const [when, setWhen] = useState(initial.when ?? '');
  const [scope, setScope] = useState(initial.scope);
  const [priority, setPriority] = useState(String(initial.priority ?? 0));
  const [args, setArgs] = useState(initial.args === undefined ? '' : JSON.stringify(initial.args, null, 2));
  const [typing, setTyping] = useState(Boolean(initial.allowWhileTyping));
  const [modal, setModal] = useState(Boolean(initial.allowWithModal));
  const [sequence, setSequence] = useState(false);
  const [physical, setPhysical] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const normalized = canonicalGestureExpression(combo.trim());
  const wantedScope = scope.trim();
  const validScope = /^[A-Za-z_][A-Za-z0-9._-]{0,119}$/.test(wantedScope);
  const numericPriority = Number(priority);
  const validPriority = /^-?\d+$/.test(priority) && Number.isInteger(numericPriority) && Math.abs(numericPriority) <= 1000;
  let parsedArgs: KeymapJson | undefined;
  let validArgs = true;
  if (args.trim()) try { const raw: unknown = JSON.parse(args); if (isKeymapJson(raw)) parsedArgs = raw; else validArgs = false; } catch { validArgs = false; }
  const error = !validArgs ? (zh ? '命令参数必须是有效且大小受限的 JSON。' : 'Arguments must be valid, bounded JSON.') : !normalized ? t('kb.invalidGesture') : !validScope ? t('kb.invalidScope') :
    !validPriority ? t('kb.invalidPriority') : !validCondition(when.trim()) ? t('kb.invalidWhen') : null;
  const proposed: KeymapBinding = {
    ...initial, combo: normalized ?? '', when: when.trim() || undefined,
    scope: wantedScope, priority: numericPriority, args: parsedArgs, allowWhileTyping: typing, allowWithModal: modal,
    platformCombos: initial.platformCombos?.[shortcutPlatform()] ? { ...initial.platformCombos, [shortcutPlatform()]: normalized ?? '' } : initial.platformCombos
  };
  const overlaps = error ? [] : bindingOverlaps(proposed, siblings);
  const exact = overlaps.filter(hit => hit.type === 'exact').map(hit => hit.id);
  const save = async (disable: string[]) => {
    if (error || saving) return;
    setSaving(true); setFailed(false);
    try { if (await onSave(proposed, disable)) onClose(); else setFailed(true); }
    catch { setFailed(true); }
    finally { setSaving(false); }
  };
  return <fieldset disabled={saving} className="space-y-3 rounded-lg border border-[var(--accent)]/35 bg-[var(--bg-input)]/25 p-3">
    <legend className="px-1 text-xs font-medium">{t('kb.draft')} · <code>{initial.commandId}</code></legend>
    <label className="grid gap-1 text-xs">{t('kb.combo')}
      <input autoFocus className={kbInput + ' font-mono'} value={combo} maxLength={256}
        onChange={e => setCombo(e.target.value)} placeholder="Seq:Mod+K>>Mod+C" />
    </label>
    <div className="flex flex-wrap items-center gap-3">
      <BindingCaptureButton physical={physical} sequence={sequence} interval={interval} onCapture={setCombo} label={t('kb.record')} />
      <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={sequence}
        onChange={e => setSequence(e.target.checked)} />{t('kb.sequence')}</label>
      <label className="inline-flex items-center gap-1.5 text-xs"><input type="checkbox" checked={physical}
        onChange={e => setPhysical(e.target.checked)} />{zh ? '录制物理键位' : 'Record physical codes'}</label>
    </div>
    <p className="text-[11px] text-[var(--text-muted)]">{t('kb.grammar')}</p>
    <div className="grid grid-cols-[1fr_6rem] gap-2">
      <label className="grid gap-1 text-xs">{t('kb.scope')}<input className={kbInput} value={scope} maxLength={120} onChange={e => setScope(e.target.value)} /></label>
      <label className="grid gap-1 text-xs">{t('kb.priority')}<input type="number" className={kbInput} value={priority} min="-1000" max="1000" onChange={e => setPriority(e.target.value)} /></label>
    </div>
    <label className="grid gap-1 text-xs">{t('kb.when')}<input className={kbInput + ' font-mono'} value={when} maxLength={512}
      onChange={e => setWhen(e.target.value)} placeholder="canvasFocus && !editorFocus" /></label>
    <details className="space-y-2 text-xs"><summary className="cursor-pointer">{zh ? '命令参数和焦点规则' : 'Command arguments and focus rules'}</summary>
      <label className="grid gap-1">{zh ? '命令参数（JSON，可留空）' : 'Command arguments (optional JSON)'}
        <textarea className={kbInput + ' font-mono'} value={args} maxLength={8192} onChange={e => setArgs(e.target.value)} /></label>
      <label className="mr-3 inline-flex items-center gap-1"><input type="checkbox" checked={typing} onChange={e => setTyping(e.target.checked)} />
        {zh ? '文本控件有焦点时允许安全组合键' : 'Allow safe shortcuts while typing'}</label>
      <label className="inline-flex items-center gap-1"><input type="checkbox" checked={modal} onChange={e => setModal(e.target.checked)} />
        {zh ? '在对话框中允许此绑定' : 'Allow in dialogs'}</label>
    </details>
    {normalized && isDefinitelySystemReserved(normalized) && <p role="status" className="text-xs text-amber-600">
      {zh ? '此组合由系统保留，不能由 Orkeva 接管。' : 'This combination is reserved by the system and cannot be intercepted by Orkeva.'}</p>}
    {(error || failed) && <p role="alert" className="text-xs text-rose-500">{error ?? t('kb.saveFailed')}</p>}
    {overlaps.length > 0 && <ul className="space-y-0.5 text-xs text-amber-600 dark:text-amber-300">
      {overlaps.map(hit => <li key={hit.id}>{hit.type === 'layout' ? (zh ? '可能与当前键盘布局冲突' : 'Possible keyboard-layout conflict') : t(hit.type === 'exact' ? 'kb.conflictExact' : hit.type === 'prefix' ? 'kb.conflictPrefix' : 'kb.conflictConditional')}: <code>{hit.id}</code></li>)}
    </ul>}
    <div className="flex flex-wrap gap-2">
      <Button size="xs" variant="primary" disabled={Boolean(error)} onClick={() => void save([])}>{t('common.save')}</Button>
      {exact.length > 0 && <Button size="xs" onClick={() => void save(exact)}>{t('kb.conflictReplace')}</Button>}
      <Button size="xs" variant="ghost" onClick={onClose}>{t('common.cancel')}</Button>
    </div>
  </fieldset>;
}
