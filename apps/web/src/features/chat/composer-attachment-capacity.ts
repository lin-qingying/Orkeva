import { attachmentCounts, CHAT_ATTACHMENT_LIMITS, type ChatAttachmentKind } from '@orkeva/shared';
import type { DraftAttachment } from './composer-draft';

type Reservation = readonly Pick<DraftAttachment, 'kind'>[];
export class AttachmentCapacity {
  private target?: AttachmentCapacity;
  private readonly reservations = new Set<Reservation>();
  constructor(private readonly read: () => readonly DraftAttachment[],
    private readonly append: (items: DraftAttachment[]) => void, private readonly changed: () => void) {}
  private current(): AttachmentCapacity { return this.target?.current() ?? this; }
  remaining() {
    const current = this.current();
    const counts = attachmentCounts([...current.read(), ...Array.from(current.reservations).flat()]);
    return { file: Math.max(0, CHAT_ATTACHMENT_LIMITS.file - counts.file),
      image: Math.max(0, CHAT_ATTACHMENT_LIMITS.image - counts.image), node: Math.max(0, CHAT_ATTACHMENT_LIMITS.node - counts.node) };
  }
  pending(): number { return this.current().reservations.size; }
  reserve(kinds: readonly ChatAttachmentKind[]) {
    const current = this.current(), requested = kinds.map(kind => ({ kind }));
    const counts = attachmentCounts(requested), remaining = current.remaining();
    if ((Object.keys(remaining) as ChatAttachmentKind[]).some(kind => counts[kind] > remaining[kind])) return;
    current.reservations.add(requested);
    current.changed();
    const finish = (items?: DraftAttachment[]) => {
      const destination = this.current();
      if (!destination.reservations.has(requested)) return;
      // Commit while still reserved. A synchronously notified subscriber cannot
      // acquire freed slots before publication of the accepted batch.
      if (items && items.length === kinds.length && items.every((item, i) => item.kind === kinds[i])) destination.append(items);
      destination.reservations.delete(requested);
      destination.changed();
    };
    return { finish };
  }
  forward(target: AttachmentCapacity) {
    const from = this.current(), to = target.current();
    if (from === to) return;
    for (const reservation of from.reservations) to.reservations.add(reservation);
    from.reservations.clear();
    from.target = to;
    from.changed(); to.changed();
  }
}
