import { useId, useState, type InputHTMLAttributes, type KeyboardEventHandler, type TextareaHTMLAttributes } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { useI18n } from '../../subsystems/i18n';
import { IconButton } from './ActionButton';
import { useFieldControlLabels } from './field-control-labels';
import { useEditorComposition } from './editor-composition';

/**
 * Standard compact field surface for native controls that are deliberately
 * kept as inputs, textareas or selects (including advanced settings).
 */
export function compactFieldClassName(className = '') {
  return 'min-w-0 rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 py-1.5 text-ui-12px text-[var(--text-primary)] ' +
    'outline-none focus:border-[var(--accent)] focus-visible:ring-2 focus-visible:ring-[var(--accent-soft)]' +
    (className ? ' ' + className : '');
}

interface InputProps extends InputHTMLAttributes<HTMLInputElement> {
  mono?: boolean;
  /** Explicit plain Return action; composing or repeated Return is never a commit. */
  onCommit?: KeyboardEventHandler<HTMLInputElement>;
}

export function Input({
  mono = false, type = 'text', className = '', onCommit, onKeyDown,
  onCompositionStart, onCompositionEnd, onBlur, ...props
}: InputProps) {
  const { t, locale } = useI18n();
  const field = useFieldControlLabels();
  const composition = useEditorComposition();
  const [revealed, setRevealed] = useState(false);
  const isPassword = type === 'password';
  const toggleId = useId();
  const fieldLabel = props['aria-label'];
  const fieldLabelledBy = props['aria-labelledby'] ?? (fieldLabel ? undefined : field.labelledBy);
  const toggleLabel = isPassword ? t(revealed ? 'common.hidePassword' : 'common.showPassword') : '';

  return (
    <div className="relative flex w-full items-center">
      <input
        type={isPassword && revealed ? 'text' : type}
        className={`h-8 w-full rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] px-2.5 text-ui-12-5px text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none transition-all duration-120 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] ${
          mono ? 'font-mono text-ui-12px' : ''
        } ${isPassword ? 'pr-8 [@media(any-pointer:coarse)]:pr-[max(2rem,32px)]' : ''} ${className}`}
        {...props}
        onCompositionStart={onCommit ? event => {
          composition.bindings.onCompositionStart(event);
          onCompositionStart?.(event);
        } : onCompositionStart}
        onCompositionEnd={onCommit ? event => {
          composition.bindings.onCompositionEnd(event);
          onCompositionEnd?.(event);
        } : onCompositionEnd}
        onBlur={onCommit ? event => {
          composition.bindings.onBlur(event);
          onBlur?.(event);
        } : onBlur}
        onKeyDown={onCommit ? event => {
          onKeyDown?.(event);
          if (event.defaultPrevented) return;
          const decision = composition.plainEnterDecision(event);
          if (decision === 'pass') return;
          event.preventDefault();
          if (decision === 'activate') onCommit(event);
        } : onKeyDown}
        aria-labelledby={fieldLabelledBy}
        aria-describedby={props['aria-describedby'] ?? field.describedBy}
      />
      {isPassword && (
        <IconButton label={toggleLabel} size="xs" id={toggleId}
          aria-label={!fieldLabelledBy && fieldLabel ? toggleLabel + (locale === 'zh-CN' ? '：' : ': ') + fieldLabel : toggleLabel}
          aria-labelledby={fieldLabelledBy ? toggleId + ' ' + fieldLabelledBy : undefined}
          icon={revealed ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
          disabled={props.disabled} onClick={() => setRevealed(v => !v)}
          className="!absolute right-1" />
      )}
    </div>
  );
}

interface TextareaProps extends TextareaHTMLAttributes<HTMLTextAreaElement> {
  mono?: boolean;
}

export function Textarea({ mono = false, className = '', ...props }: TextareaProps) {
  const field = useFieldControlLabels();
  return (
    <textarea
      className={`w-full resize-none rounded-lg border border-[var(--border-default)] bg-[var(--bg-input)] p-2.5 text-ui-12-5px leading-relaxed text-[var(--text-primary)] placeholder-[var(--text-muted)] outline-none transition-all duration-120 focus:border-[var(--accent)] focus:ring-2 focus:ring-[var(--accent-soft)] ${
        mono ? 'font-mono text-ui-12px' : ''
      } ${className}`}
      {...props}
      aria-labelledby={props['aria-labelledby'] ?? (props['aria-label'] ? undefined : field.labelledBy)}
      aria-describedby={props['aria-describedby'] ?? field.describedBy}
    />
  );
}
