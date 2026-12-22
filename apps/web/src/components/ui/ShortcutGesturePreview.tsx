import { Fragment } from 'react';
import { useI18n } from '../../subsystems/i18n';
import { parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { formatComboLabel } from '../../subsystems/keybindings/label';
import { Kbd } from './Kbd';

/** Explicit stored/draft expression, not an actionable command or a live hint. */
export function ShortcutGesturePreview({ value, className = '' }: { value: string; className?: string }) {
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
