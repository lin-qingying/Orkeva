import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import { ActionButton } from '../../components/ui/ActionButton';
import { useSettingsStore } from '../../stores/settingsStore';
import { useI18n } from '../../subsystems/i18n';

/** Failed preferences are unknown, not defaults. Other settings sections can
 * keep their own independently loaded content available while this read retries. */
export function SettingsReadBoundary({ required, heading, children }: {
  required: boolean; heading: RefObject<HTMLHeadingElement | null>; children: ReactNode;
}) {
  const { t } = useI18n();
  const known = useSettingsStore(s => Boolean(s.settings));
  const phase = useSettingsStore(s => s.readStatus);
  const load = useSettingsStore(s => s.loadSettings);
  const [requested, setRequested] = useState(false);
  const focusOwner = useRef<HTMLButtonElement | null>(null);
  const ready = known && phase !== 'error' && phase !== 'loading';
  useEffect(() => {
    if (!known && phase === 'idle') void load();
  }, [known, phase, load]);
  useLayoutEffect(() => {
    if (!ready) return;
    const owner = focusOwner.current;
    focusOwner.current = null;
    // Only a keyboard user left on the now-removed retry needs a hand-off.
    // Never steal focus from another field, dialog, or a newly chosen section.
    const target = heading.current;
    if (owner && !owner.isConnected && target?.isConnected && !target.closest('[inert]') &&
      target.ownerDocument.activeElement === target.ownerDocument.body) target.focus({ preventScroll: true });
  }, [ready, heading]);
  const failed = phase === 'error' || (!known && phase === 'loaded');
  const loading = !failed && !ready;
  const retry = t('settings.readRetry');
  return <>
    {!ready && <div className="mx-3 mt-3 shrink-0 space-y-2 rounded-lg border border-[var(--border-subtle)] px-3 py-2.5 sm:mx-6">
      {failed ? <p role="alert" className="text-sm text-[var(--text-primary)]">
        {t(known ? 'settings.refreshFailed' : 'settings.readFailed')}
      </p> : <p role="status" className="text-sm text-[var(--text-muted)]">{t('settings.readLoading')}</p>}
      {(failed || requested) && <ActionButton label={retry} tooltip={false} size="sm" variant="secondary"
        aria-disabled={loading || undefined}
        onBlur={e => { if (e.relatedTarget) focusOwner.current = null; }}
        onClick={e => {
          if (useSettingsStore.getState().readStatus === 'loading') return;
          focusOwner.current = e.currentTarget === e.currentTarget.ownerDocument.activeElement ? e.currentTarget : null;
          setRequested(true);
          void load();
        }}><span>{retry}</span></ActionButton>}
    </div>}
    {(known || !required) && children}
  </>;
}
