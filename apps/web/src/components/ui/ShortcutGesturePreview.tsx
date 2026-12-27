import { useI18n } from '../../subsystems/i18n';
import { parseGestureExpression } from '../../subsystems/keybindings/gesture-expression';
import { ShortcutKeycap } from './ShortcutHint';

/** Explicit stored/draft expression, not an actionable command or a live hint. */
export function ShortcutGesturePreview({ value, className = '' }: { value: string; className?: string }) {
  const { t } = useI18n();
  if (!parseGestureExpression(value)) return <span className={className}>{value || t('settings.keybindings.unbound')}</span>;
  return <ShortcutKeycap combo={value} layout="individual" className={className} />;
}
