import { forwardRef, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CircleDot, Keyboard } from 'lucide-react';
import { Button } from '../../components/ui/Button';
import { ShortcutGesturePreview } from '../../components/ui/ShortcutGesturePreview';
import { useI18n } from '../../subsystems/i18n';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { setShortcutCaptureActive } from '../../subsystems/keybindings/recording';
import { startGestureCapture } from './gesture-capture';

export interface ShortcutCaptureFieldProps {
  label: string;
  value: string;
  onCapture(value: string): void;
  onAccept?(): void;
  /** Whether bare Enter can currently reach onAccept on this recording field. */
  onAcceptAvailableChange?(available: boolean): void;
  onCancel?(): void;
  onPause?(): void;
  /** Used by filters that mount only in response to their explicit record action. */
  activateOnMount?: boolean;
  physical?: boolean;
  tap?: boolean;
  allowRepeat?: boolean;
  showStatus?: boolean;
  /** Disable recording while the owner is committing the captured draft. */
  disabled?: boolean;
  interval?: number;
  className?: string;
  placeholder?: string;
}

/** The button starts capture on activation, never solely on tab focus. */
export const ShortcutCaptureField = forwardRef<HTMLButtonElement, ShortcutCaptureFieldProps>(
  function ShortcutCaptureField(props, forwarded) {
    const { t } = useI18n();
    const node = useRef<HTMLButtonElement | null>(null);
    const session = useRef<(() => void) | null>(null);
    const current = useRef(props);
    current.current = props;
    const [preview, setPreview] = useState('');
    const [active, setActive] = useState(false);
    const statusId = useId();

    const updateRef = useCallback((element: HTMLButtonElement | null) => {
      node.current = element;
      if (typeof forwarded === 'function') forwarded(element);
      else if (forwarded) forwarded.current = element;
    }, [forwarded]);

    const stop = useCallback(() => {
      if (!session.current) return;
      session.current();
      session.current = null;
      setShortcutCaptureActive(false);
      current.current.onAcceptAvailableChange?.(false);
    }, []);
    const pause = useCallback(() => {
      if (!session.current) return;
      stop();
      setPreview('');
      setActive(false);
      current.current.onPause?.();
    }, [stop]);
    const activate = useCallback(() => {
      const surface = node.current;
      if (!surface || session.current || current.current.disabled) return;
      const doc = surface.ownerDocument;
      // Some browsers do not focus buttons on pointer activation.
      surface.focus({ preventScroll: true });
      if (doc.hidden || !doc.hasFocus() || doc.activeElement !== surface) return;
      const win = doc.defaultView;
      const dispose = startGestureCapture(surface, {
        step: value => {
          const { allowRepeat, onCapture } = current.current;
          // A following Enter must see the just-recorded value and its conflicts.
          if (allowRepeat) flushSync(() => onCapture(value));
          else onCapture(value);
        },
        preview: setPreview,
        accept: current.current.onAccept ? () => current.current.onAccept?.() : undefined,
        cancel: () => current.current.onCancel?.(),
      }, current.current.interval ?? 400, undefined, current.current.physical ?? false,
      { tap: current.current.tap ?? false, allowRepeat: current.current.allowRepeat, pauseOnBlur: true });
      win?.addEventListener('blur', pause);
      session.current = () => {
        dispose();
        win?.removeEventListener('blur', pause);
      };
      setShortcutCaptureActive(true);
      setActive(true);
      current.current.onAcceptAvailableChange?.(Boolean(current.current.onAccept));
    }, [pause]);

    useLayoutEffect(() => {
      const surface = node.current;
      if (!surface) return;
      const doc = surface.ownerDocument;
      const visibility = () => { if (doc.hidden) pause(); };
      if (props.activateOnMount) activate();
      doc.addEventListener('visibilitychange', visibility);
      return () => {
        doc.removeEventListener('visibilitychange', visibility);
        stop();
      };
    }, [activate, pause, props.activateOnMount, stop]);

    useLayoutEffect(() => { if (props.disabled) pause(); }, [props.disabled, pause]);

    const recording = active && !props.disabled;
    const display = recording && preview ? preview : props.value;
    const state = recording ? (preview ? 'preview' : 'listening') : 'idle';
    const status = t(props.disabled ? 'common.saving' : state === 'preview' ? 'kb.capturePreview'
      : state === 'listening' ? 'kb.captureListening' : 'kb.captureIdle');
    const StatusIcon = recording ? CircleDot : Keyboard;
    return <>
      <Button ref={updateRef} variant="plain" type="button" aria-label={props.label} disabled={props.disabled}
        aria-describedby={props.showStatus ? statusId : undefined}
        aria-keyshortcuts={recording || props.disabled ? undefined : 'Enter Space'}
        data-shortcut-capture={recording ? 'active' : 'idle'} data-capture-state={state}
        onClick={activate} onBlur={pause}
        onCompositionStart={() => { if (session.current) current.current.onAcceptAvailableChange?.(false); }}
        onCompositionEnd={() => { if (session.current) current.current.onAcceptAvailableChange?.(Boolean(current.current.onAccept)); }}
        className={`@container/capture flex min-h-8 min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-md border bg-[var(--bg-input)] px-2 text-left text-ui-12px outline-none transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${recording ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/25' : 'border-[var(--border-default)] hover:border-[var(--border-strong)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-strong)]'} ${props.className ?? ''}`}>
        <span className="min-w-0 shrink overflow-hidden">
          {display ? <ShortcutGesturePreview value={display} /> :
            <span className="whitespace-nowrap text-[var(--text-muted)]">{props.showStatus && !recording ? '—' : (props.placeholder ?? t('settings.pressKeys'))}</span>}
        </span>
        {props.showStatus && <span aria-hidden="true" data-capture-status-label title={status}
          className={`ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 text-ui-10px leading-4 ${recording ? 'bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
          <StatusIcon size={12} className={recording ? 'text-[var(--accent)]' : undefined} />
          <span className="sr-only @min-[9rem]/capture:not-sr-only">{status}</span>
        </span>}
      </Button>
      {props.showStatus && <span id={statusId} role="status" className="sr-only">
        {status}{display ? ': ' + formatComboLabel(display, t) : ''}
      </span>}
    </>;
  },
);
