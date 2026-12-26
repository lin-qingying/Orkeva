import { EditorForm } from '../../components/ui/EditorForm';
import { useEffect, useRef, useState } from 'react';
import { type KeymapPresetId, type KeymapSettings } from '@orkeva/shared';
import { Button } from '../../components/ui/Button';
import { Dialog } from '../../components/ui/Dialog';
import { useI18n } from '../../subsystems/i18n';
import { KEYBINDING_PRESETS } from '../../subsystems/keybindings/registry';

type Profile = KeymapSettings['profiles'][number];
type Props = {
  view: 'profile' | 'options';
  close: () => void;
  activeProfile: Profile | undefined;
  defaultPreset: KeymapPresetId;
  profiles: readonly Profile[];
  onCreateProfile: (name: string) => Promise<boolean>;
  onChoosePreset: (preset: KeymapPresetId | undefined) => Promise<boolean>;
  interval: number;
  onSaveInterval: (interval: number) => Promise<boolean>;
};

const control = 'h-8 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 text-ui-12px text-[var(--text-primary)] outline-none focus:border-[var(--accent)]';

export function KeybindingPreferencesDialog(props: Props) {
  const { t } = useI18n();
  const title = t(props.view === 'profile' ? 'kb.disclosure' : 'kb.options');
  return <Dialog open nested ariaLabel={title} closeLabel={t('common.close')} onClose={props.close} title={title}
    maxWidthClass="max-w-[420px]">
    <PreferencesContent {...props} />
  </Dialog>;
}

function PreferencesContent({ view, close, activeProfile, defaultPreset, profiles, onCreateProfile, onChoosePreset, interval, onSaveInterval }: Props) {
  const { t } = useI18n();
  const [profileName, setProfileName] = useState('');
  const [delay, setDelay] = useState(String(interval));
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const pendingRef = useRef(false);
  const revision = useRef(0);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    // A freshly reopened options visit may have initially painted another
    // visit's optimistic value. Follow its eventual authority until this
    // editor has its own raw input or submitted save.
    if (view === 'options' && revision.current === 0 && !pendingRef.current) setDelay(String(interval));
  }, [view, interval]);
  const edited = () => { revision.current++; setError(''); setNotice(''); };
  const save = async (action: () => Promise<boolean>, closeOnSuccess = false) => {
    if (pendingRef.current) return;
    const submitted = revision.current;
    pendingRef.current = true;
    setPending(true); setError(''); setNotice('');
    try {
      const accepted = await action();
      if (!mounted.current) return;
      if (accepted) {
        if (closeOnSuccess && revision.current === submitted) close();
        else if (revision.current !== submitted) setNotice(t('kb.earlierSaved'));
      } else setError(t('kb.saveFailed'));
    } catch {
      if (mounted.current) setError(t('kb.saveFailed'));
    } finally {
      pendingRef.current = false;
      if (mounted.current) setPending(false);
    }
  };
  return <div className="max-h-[76dvh] space-y-3 overflow-auto p-5">
      {view === 'profile' ? <>
        <label className="grid gap-1.5 text-ui-12px text-[var(--text-secondary)]">
          {t('kb.preset')}
          <select className={control} data-dialog-initial-focus disabled={pending} value={activeProfile ? activeProfile.presetId ?? '' : defaultPreset}
            onChange={e => { const value = e.target.value; void save(() => onChoosePreset(value ? value as KeymapPresetId : undefined)); }}>
            {activeProfile && <option value="">{t('kb.inheritBase', { name: t(KEYBINDING_PRESETS.find(p => p.id === defaultPreset)!.labelKey) })}</option>}
            {KEYBINDING_PRESETS.map(p => <option key={p.id} value={p.id}>{t(p.labelKey)}</option>)}
          </select>
        </label>
        <EditorForm className="space-y-3" onSubmit={e => {
          e.preventDefault();
          if (pendingRef.current) return;
          const title = profileName.trim();
          if (!title || profiles.some(profile => profile.name === title)) { setError(t('kb.enterName')); return; }
          void save(() => onCreateProfile(title), true);
        }}>
          <label className="grid gap-1.5 text-ui-12px text-[var(--text-secondary)]">
            {t('kb.newProfile')}
            <input className={control} maxLength={120} value={profileName} onChange={e => { edited(); setProfileName(e.target.value); }} />
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={close}>{t('common.close')}</Button>
            <Button type="submit" variant="primary" disabled={pending || !profileName.trim()}>{t('common.create')}</Button>
          </div>
        </EditorForm>
      </> : <EditorForm className="space-y-3" onSubmit={e => {
        e.preventDefault(); if (pendingRef.current) return; const n = Number(delay);
        if (!delay || !Number.isInteger(n) || n < 150 || n > 1500) return;
        // The shared transaction, not an optimistic interval prop, decides no-op acceptance.
        void save(() => onSaveInterval(n), true);
      }}>
        <label className="grid gap-1.5 text-ui-12px text-[var(--text-secondary)]">
          {t('settings.keybindings.tapInterval')}
          <input className={control + ' w-28'} data-dialog-initial-focus required type="number" min={150} max={1500} step={1}
            value={delay} onChange={e => { edited(); setDelay(e.target.value); }} />
        </label>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" onClick={close}>{t('common.cancel')}</Button>
          <Button type="submit" variant="primary" disabled={pending}>{t('common.save')}</Button>
        </div>
      </EditorForm>}
      {notice && <p role="status" className="text-ui-11px text-[var(--text-muted)]">{notice}</p>}
      {error && <p role="alert" className="text-ui-11px text-rose-500 dark:text-rose-300">{error}</p>}
  </div>;
}
