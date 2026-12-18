import { Button } from '../../components/ui/Button';

interface EdgeEndpointNavigationProps {
  sourceId: string | undefined;
  targetId: string | undefined;
  labels: { group: string; source: string; target: string };
  selectNode: (nodeId: string) => void;
}

export function EdgeEndpointNavigation({ sourceId, targetId, labels, selectNode }: EdgeEndpointNavigationProps) {
  const endpoints = [
    { side: 'source', id: sourceId, label: labels.source },
    { side: 'target', id: targetId, label: labels.target },
  ];
  return (
    <div
      role="group"
      aria-label={labels.group}
      data-canvas-read-only-preview
      className="nokey flex min-w-0 flex-wrap items-center gap-1"
    >
      {endpoints.map(({ side, id, label }) => (
        <Button
          key={side}
          variant="ghost"
          size="xs"
          className="focus-visible:ring-2 focus-visible:ring-[var(--accent)]"
          disabled={id === undefined}
          onClick={() => {
            if (id !== undefined) selectNode(id);
          }}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}
