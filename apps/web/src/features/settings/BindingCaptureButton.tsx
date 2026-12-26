import { useLayoutEffect, useRef, useState, type MouseEvent } from 'react';
import { Keyboard } from 'lucide-react';
import { ActionButton, IconButton } from '../../components/ui/ActionButton';
import { Button } from '../../components/ui/Button';
import { useI18n } from '../../subsystems/i18n';
import { ShortcutCaptureField } from './ShortcutCaptureField';

interface BindingCaptureButtonProps {
  physical?: boolean;
  sequence?: boolean;
  interval: number;
  label: string;
  compact?: boolean;
  onCapture(value: string): void;
}

export function BindingCaptureButton({ sequence, interval, onCapture, label, physical = false, compact = false }: BindingCaptureButtonProps) {
  const { t } = useI18n();
  const [active, setActive] = useState(false);
  const [steps, setSteps] = useState<string[]>([]);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const restore = useRef(false);
  const finish = (restoreFocus: boolean) => {
    restore.current = restoreFocus;
    setActive(false);
  };
  useLayoutEffect(() => {
    if (!active && restore.current) {
      restore.current = false;
      trigger.current?.focus();
    }
  }, [active]);
  const completeSequence = () => {
    if (!steps.length) return;
    onCapture(steps.length === 1 ? steps[0]! : `Seq:${steps.join('>>')}`);
    finish(true);
  };
  const activationProps = {
    ref: trigger,
    'aria-pressed': active,
    onMouseDown: (event: MouseEvent<HTMLButtonElement>) => { if (active) event.preventDefault(); },
    onClick: () => {
      if (active) { finish(true); return; }
      setSteps([]);
      setActive(true);
    },
  };
  const triggerClass = `inline-flex h-7 shrink-0 items-center justify-center gap-1 rounded-md text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-1 focus-visible:outline-[var(--accent)] ${active ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : ''}`;

  return <div className="inline-flex shrink-0 items-center gap-1">
    {compact ? <IconButton {...activationProps} label={label} icon={<Keyboard size={14} />} className={triggerClass} /> :
      <ActionButton {...activationProps} label={label} variant="plain" className={triggerClass + ' px-2 text-ui-11px'}>
        <Keyboard size={14} aria-hidden="true" /><span>{label}</span>
      </ActionButton>}
    {active && <ShortcutCaptureField label={label} activateOnMount physical={physical} tap={!sequence && !physical} interval={interval}
      className={compact ? 'h-7 min-h-7 w-28' : 'min-w-24'}
      value={steps.length > 1 ? `Seq:${steps.join('>>')}` : steps[0] ?? ''}
      onCapture={(value) => {
        if (sequence) { setSteps((previous) => [...previous, value].slice(0, 8)); return; }
        onCapture(value);
        finish(true);
      }}
      onPause={() => { if (!sequence) finish(false); }} onCancel={() => finish(true)}
      onAccept={sequence ? completeSequence : undefined} />}
    {active && sequence && steps.length > 0 && <Button size="xs" onClick={completeSequence}>
      {t('settings.keybindings.finishSequence')}
    </Button>}
  </div>;
}
