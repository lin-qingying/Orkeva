import { useStore } from '@xyflow/react';
import { Maximize2, Minus, Plus } from 'lucide-react';
import { IconButton } from '../../components/ui/ActionButton';
import { useI18n } from '../../subsystems/i18n';
import { canvasZoomActions } from './canvas-zoom';

export function CanvasZoomActions({ zoomBy, fit }: { zoomBy: (factor: number) => void; fit: () => void }) {
  const { t } = useI18n();
  // Listen only here, so viewport animation does not re-render the canvas.
  const zoom = useStore(state => state.transform[2]);
  const { canZoomIn, canZoomOut } = canvasZoomActions(zoom);

  return <div className="flex shrink-0 items-center gap-1">
    <IconButton size="xs" touchTarget="comfortable" label={t('canvas.zoomOut')} disabled={!canZoomOut}
      icon={<Minus className="h-3.5 w-3.5" />} onClick={() => zoomBy(1 / 1.2)} />
    <IconButton size="xs" touchTarget="comfortable" label={t('canvas.zoomIn')} disabled={!canZoomIn}
      icon={<Plus className="h-3.5 w-3.5" />} onClick={() => zoomBy(1.2)} />
    <IconButton size="xs" touchTarget="comfortable" label={t('canvas.fitView')}
      icon={<Maximize2 className="h-3.5 w-3.5" />} onClick={() => fit()} />
  </div>;
}
