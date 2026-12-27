import type { ReactNode } from 'react';
import type { InspectorPlacement } from './canvas-inspector-placement';
import './canvas-inspector-placement.css';

type Props = {
  children: ReactNode;
  inspector?: ReactNode;
  floatingAssistant?: ReactNode;
  placement?: InspectorPlacement;
  viewportDock?: boolean;
};

/** The inspector is always the same sibling. Only its CSS slot changes. */
export function CanvasWorkspace({ children, inspector, floatingAssistant, placement = 'anchored', viewportDock = false }: Props) {
  return (
    <div className="orkeva-canvas-workspace">
      <div className="orkeva-canvas-workspace-grid" data-inspector-placement={placement} data-inspector-viewport-dock={viewportDock || undefined}>
        {children}
        {inspector && <div className="orkeva-canvas-inspector-slot">{inspector}</div>}
        {floatingAssistant && (
          <div className="orkeva-canvas-floating-assistant" data-canvas-workspace-assistant>{floatingAssistant}</div>
        )}
      </div>
    </div>
  );
}
