import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/Button';
import { useI18n } from '../../subsystems/i18n';
import { setShortcutCaptureActive } from '../../subsystems/keybindings/recording';
import { startGestureCapture } from './gesture-capture';

export function BindingCaptureButton({ sequence, interval, onCapture, label, physical = false }: {
  physical?: boolean; sequence?: boolean; interval: number; label: string; onCapture: (value: string) => void;
}) {
  const { t } = useI18n();
  const [active, setActive] = useState(false);
  const [preview, setPreview] = useState('');
  const [steps, setSteps] = useState<string[]>([]);
  const callback = useRef(onCapture);
  callback.current = onCapture;
  const region = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!active) return;
    const finish = () => setActive(false);
    setShortcutCaptureActive(true);
    const dispose = startGestureCapture(window, {
      step(value) {
        if (sequence) { setSteps((items) => [...items, value].slice(0, 8)); setPreview(''); }
        else { callback.current(value); finish(); }
      },
      preview: setPreview, cancel: finish,
    }, interval, undefined, physical);
    const leave = (e: FocusEvent) => {
      if (e.target instanceof Node && !region.current?.contains(e.target)) finish();
    };
    const visibility = () => { if (document.hidden) finish(); };
    document.addEventListener('focusin', leave);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      dispose(); setShortcutCaptureActive(false);
      document.removeEventListener('focusin', leave);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [active, interval, sequence, physical]);
  return <div ref={region} className="inline-flex flex-wrap items-center gap-1.5">
    <Button size="xs" aria-pressed={active} onClick={() => {
      setSteps([]); setPreview(''); setActive(!active);
    }}>{active ? t('common.cancel') : label}</Button>
    {active && <span role="status" className="font-mono text-xs">{[...steps, preview].filter(Boolean).join(' → ') || t('settings.pressKeys')}</span>}
    {active && sequence && steps.length > 0 && <Button size="xs" onClick={() => {
      callback.current(steps.length === 1 ? steps[0]! : 'Seq:' + steps.join('>>')); setActive(false);
    }}>{t('settings.keybindings.finishSequence')}</Button>}
  </div>;
}
