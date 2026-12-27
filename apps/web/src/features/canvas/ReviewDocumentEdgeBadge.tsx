import { AlertTriangle, LockKeyhole } from 'lucide-react';
import {
  reviewDocumentEdgeLabels, type ReviewDocumentEdgePresentation,
} from './review-document-edge-presentation';

type Props = { presentation: ReviewDocumentEdgePresentation; isZh: boolean };

export function ReviewDocumentEdgeBadge({ presentation, isZh }: Props) {
  const unavailable = presentation.status !== 'saved';
  const Icon = unavailable ? AlertTriangle : LockKeyhole;
  return (
    <span aria-hidden="true" data-review-document-edge-badge={presentation.status}
      className={`pointer-events-none flex shrink-0 items-center gap-1 whitespace-nowrap text-ui-10px font-medium tabular-nums ${unavailable
        ? 'text-amber-700 dark:text-amber-300'
        : 'text-[var(--text-secondary)]'}`}>
      <Icon aria-hidden="true" className="h-2.5 w-2.5" />
      {reviewDocumentEdgeLabels(presentation, isZh).badge}
    </span>
  );
}

type RailProps = {
  path: string;
  presentation?: ReviewDocumentEdgePresentation;
  dimmed: boolean;
  strokeWidth: number;
  opacity: number;
};

/** Put a thin patterned casing on the existing edge rather than drop an
 * opaque label on the midpoint, where paths or endpoint ports can overlap. */
export function ReviewDocumentEdgeRail({ path, presentation, dimmed, strokeWidth, opacity }: RailProps) {
  if (!presentation || dimmed) return null;
  return (
    <path aria-hidden="true" data-review-document-edge-rail={presentation.status} d={path}
      fill="none" stroke="var(--text-secondary)" strokeWidth={strokeWidth + 2.2}
      strokeOpacity={Math.min(opacity * 0.85, 0.62)} strokeLinecap="butt"
      strokeDasharray={presentation.status === 'saved' ? '4 4' : '1.5 4.5'}
      pointerEvents="none" />
  );
}
