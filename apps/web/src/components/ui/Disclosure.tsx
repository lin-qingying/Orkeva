import { useId, type ReactNode } from 'react';
import { Button } from './Button';

interface DisclosureProps {
  expanded: boolean;
  onExpandedChange: (expanded: boolean) => void;
  header: ReactNode;
  /** A status without detail is readable but is not a button or Tab stop. */
  panel: ReactNode | null;
  className?: string;
  headerClassName?: string;
  triggerClassName?: string;
  panelClassName?: string;
}

export function Disclosure({
  expanded, onExpandedChange, header, panel, className,
  headerClassName, triggerClassName, panelClassName,
}: DisclosureProps) {
  const panelId = useId();
  return (
    <div className={className}>
      {panel == null ? (
        <div className={headerClassName}>{header}</div>
      ) : (
        <>
          <Button variant="plain" size="auto"
            className={[headerClassName, 'cursor-pointer', triggerClassName].filter(Boolean).join(' ')}
            aria-expanded={expanded} aria-controls={panelId}
            onClick={() => onExpandedChange(!expanded)}>
            {header}
          </Button>
          {/* The id stays resolvable when collapsed, without mounting the
              child content (or adding a landmark for every tool step). */}
          <div id={panelId} hidden={!expanded} className={panelClassName}>
            {expanded ? panel : null}
          </div>
        </>
      )}
    </div>
  );
}
