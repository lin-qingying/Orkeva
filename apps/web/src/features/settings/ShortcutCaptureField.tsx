import { Fragment, forwardRef, useCallback, useId, useLayoutEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { CircleDot, Keyboard } from 'lucide-react';
import { Kbd } from '../../components/ui/Kbd';
import { useI18n } from '../../subsystems/i18n';
import { parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { setShortcutCaptureActive } from '../../subsystems/keybindings/recording';
import { startGestureCapture } from './gesture-capture';

export function ShortcutKeycaps({ value, className = '' }: { value: string; className?: string }) {
  const { t, locale } = useI18n();
  const parsed = parseGestureExpression(value);
  if (!parsed) return <span className={className}>{value || t('settings.keybindings.unbound')}</span>;
  const zh = locale === 'zh-CN';
  function keyLabel(token: string) {
    const physical = token.startsWith('Code:');
    const key = physical ? token.slice(5) : token;
    const modifier = /^(?:(Left|Right)(Ctrl|Shift|Alt|Meta)|(Control|Shift|Alt|Meta)(Left|Right))$/.exec(key);
    if (modifier) {
      const side = modifier[1] || modifier[4];
      const name = (modifier[2] || modifier[3]) === 'Control' ? 'Ctrl' : (modifier[2] || modifier[3]);
      return `${zh ? (side === 'Left' ? '左' : '右') : (side === 'Left' ? 'L' : 'R')} ${name}`;
    }
    if (key.startsWith('Numpad')) return `Num ${key.slice(6)}`;
    return formatComboLabel(physical ? key.replace(/^(Key|Digit)(?=[A-Z0-9]$)/, '') : key, t);
  }
  const steps = parsed.kind === 'sequence' ? parsed.steps.map((step) => step.tokens) :
    parsed.kind === 'tap' ? [[parsed.token]] : [parsed.chord.tokens];
  const label = steps.map(tokens => tokens.map(keyLabel).join(' + ')).join(zh ? '，然后 ' : ', then ');
  const detail = parsed.kind === 'tap' ? ` ×${parsed.count}` :
    parsed.kind === 'hold' ? (zh ? `，长按 ${parsed.ms} 毫秒` : `, hold ${parsed.ms} ms`) :
    parsed.kind === 'up' ? (zh ? '，松开时' : ', on release') :
    parsed.kind === 'repeat' ? (zh ? '，重复时' : ', on repeat') : '';
  return <span className={`inline-flex min-w-0 items-center gap-0.5 whitespace-nowrap ${className}`}
    title={label + detail}>
    {steps.map((tokens, index) => <Fragment key={index}>
      {index > 0 && <span aria-hidden="true" className="px-0.5 text-[var(--text-muted)]">→</span>}
      {tokens.map((token) => <Kbd key={token}>{keyLabel(token)}</Kbd>)}
    </Fragment>)}
    {parsed.kind === 'tap' && <span className="ml-1 text-[10px] text-[var(--text-muted)]">×{parsed.count}</span>}
    {parsed.kind === 'hold' && <span className="ml-1 text-[10px] text-[var(--text-muted)]">{parsed.ms} ms</span>}
    {parsed.kind === 'up' && <span className="ml-1 text-[10px] text-[var(--text-muted)]">↑</span>}
    {parsed.kind === 'repeat' && <span className="ml-1 text-[10px] text-[var(--text-muted)]">↻</span>}
  </span>;
}

export interface ShortcutCaptureFieldProps {
  label: string;
  value: string;
  onCapture(value: string): void;
  onAccept?(): void;
  onCancel?(): void;
  onPause?(): void;
  autoFocus?: boolean;
  physical?: boolean;
  tap?: boolean;
  allowRepeat?: boolean;
  showStatus?: boolean;
  interval?: number;
  className?: string;
  placeholder?: string;
}

/** A keyboard-focusable, non-text field. No keyboard listener on window or document. */
export const ShortcutCaptureField = forwardRef<HTMLDivElement, ShortcutCaptureFieldProps>(
  function ShortcutCaptureField(props, forwarded) {
    const { t } = useI18n();
    const node = useRef<HTMLDivElement | null>(null);
    const session = useRef<(() => void) | null>(null);
    const current = useRef(props);
    current.current = props;
    const [preview, setPreview] = useState('');
    const [active, setActive] = useState(false);
    const statusId = useId();

    const updateRef = useCallback((element: HTMLDivElement | null) => {
      node.current = element;
      if (typeof forwarded === 'function') forwarded(element);
      else if (forwarded) forwarded.current = element;
    }, [forwarded]);

    const stop = useCallback(() => {
      if (!session.current) return;
      session.current();
      session.current = null;
      setShortcutCaptureActive(false);
    }, []);
    const pause = useCallback(() => {
      if (!session.current) return;
      stop();
      setPreview('');
      setActive(false);
      current.current.onPause?.();
    }, [stop]);
    const focus = useCallback(() => {
      const surface = node.current;
      if (!surface || session.current) return;
      const doc = surface.ownerDocument;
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
        accept: () => current.current.onAccept?.(),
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
    }, [pause]);

    useLayoutEffect(() => {
      const surface = node.current;
      if (!surface) return;
      const doc = surface.ownerDocument;
      const win = doc.defaultView;
      const visibility = () => { if (doc.hidden) pause(); else focus(); };
      if (props.autoFocus) surface.focus();
      focus();
      win?.addEventListener('focus', focus);
      doc.addEventListener('visibilitychange', visibility);
      return () => {
        win?.removeEventListener('focus', focus);
        doc.removeEventListener('visibilitychange', visibility);
        stop();
      };
    }, [focus, pause, props.autoFocus, stop]);

    const display = active && preview ? preview : props.value;
    const state = active ? (preview ? 'preview' : 'listening') : 'idle';
    const status = t(state === 'preview' ? 'kb.capturePreview' : state === 'listening' ? 'kb.captureListening' : 'kb.captureIdle');
    const StatusIcon = active ? CircleDot : Keyboard;
    return <div ref={updateRef} tabIndex={0} role="group" aria-label={props.label}
      aria-describedby={props.showStatus ? statusId : undefined}
      data-shortcut-capture={active ? 'active' : 'idle'} data-capture-state={state}
      onFocus={focus} onBlur={pause}
      onPointerDown={() => node.current?.focus({ preventScroll: true })}
      className={`@container/capture flex min-h-8 min-w-0 cursor-pointer items-center gap-2 overflow-hidden rounded-md border bg-[var(--bg-input)] px-2 text-[12px] outline-none transition-colors ${active ? 'border-[var(--accent)] ring-1 ring-[var(--accent)]/25' : 'border-[var(--border-default)] hover:border-[var(--border-strong)]'} ${props.className ?? ''}`}>
      <span className="min-w-0 shrink overflow-hidden" aria-live="polite">
        {display ? <ShortcutKeycaps value={display} /> :
          <span className="whitespace-nowrap text-[var(--text-muted)]">{props.showStatus && !active ? '—' : (props.placeholder ?? t('settings.pressKeys'))}</span>}
      </span>
      {props.showStatus && <span id={statusId} role="status" title={status}
        className={`ml-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded px-1 py-0.5 text-[10px] leading-4 ${active ? 'bg-[var(--accent-soft)] font-medium text-[var(--text-primary)]' : 'text-[var(--text-secondary)]'}`}>
        <StatusIcon size={12} aria-hidden="true" className={active ? 'text-[var(--accent)]' : undefined} />
        <span className="sr-only @min-[9rem]/capture:not-sr-only">{status}</span>
      </span>}
    </div>;
  },
);
