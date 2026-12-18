import { useRef, type ReactNode } from 'react';
import { VerticalResizeHandle } from '../components/ui/SplitPane';
import { NodeComposerDialog } from '../features/canvas/NodeComposerDialog';
import { AssistantDrawerHeader } from '../features/chat/AssistantDrawer';
import { ConversationFeed } from '../features/chat/ConversationFeed';
import { useLayoutStore } from '../stores/layoutStore';

/** One task visit owns one in-memory conversation, even when the first
 * confirmed graph switches its presentation from full page to a drawer. */
export function VerifiedTaskSurface({ showCanvas, canvas, status }: {
  showCanvas: boolean;
  canvas: ReactNode;
  status: ReactNode;
}) {
  const region = useRef<HTMLDivElement>(null);
  const open = useLayoutStore(s => s.assistantOpen);
  const docked = useLayoutStore(s => s.assistantDocked);
  const ratio = useLayoutStore(s => s.assistantDockedRatio);
  const resize = useLayoutStore(s => s.adjustAssistantDockedRatio);
  const reset = useLayoutStore(s => s.resetAssistantDockedRatio);
  const panelClass = !showCanvas ? 'flex h-full min-w-0 flex-1 flex-col overflow-hidden'
    : !open ? 'hidden'
    : docked ? 'flex h-full shrink-0 flex-col overflow-hidden bg-[var(--bg-panel)]'
    : 'orkeva-panel-in absolute top-3 right-0 bottom-[58px] z-30 flex w-[364px] max-w-[calc(100%-16px)] flex-col overflow-hidden rounded-l-2xl border-y border-l border-[var(--border-default)] bg-[var(--bg-panel)] shadow-[var(--shadow-popover)]';
  return (
    <div ref={region} className="relative flex h-full min-w-0 flex-1 overflow-hidden">
      {showCanvas && <div className="relative min-w-0 flex-1 overflow-hidden">
        {canvas}
        {status && <div className="absolute inset-x-0 top-0 z-20 bg-[var(--bg-panel)]">{status}</div>}
      </div>}
      {showCanvas && open && docked && <VerticalResizeHandle
        onResize={dx => resize(-dx, region.current?.clientWidth || window.innerWidth)}
        onDoubleClick={reset}
      />}
      <section className={panelClass}
        style={showCanvas && open && docked ? { width: Math.round((Number.isFinite(ratio) ? ratio : 0.5) * 1000) / 10 + '%' } : undefined}>
        {!showCanvas && status}
        {showCanvas && <AssistantDrawerHeader />}
        <div className="min-h-0 flex-1 overflow-hidden"><ConversationFeed standalone={!showCanvas} stableComposer composerVisible={!showCanvas || open} /></div>
      </section>
      <NodeComposerDialog recoverOnDisconnect />
    </div>
  );
}
