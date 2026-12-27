/** In-memory, one-shot reader position for a change of assistant placement.
 * No chat text, persisted history, or DOM element is stored in the anchor. */
export type ChatReadingAnchor =
  | { kind: 'end' }
  | { kind: 'reading'; progress: number; message?: { id: string; offset: number; clipped: number }; neighbours: string[] };

type ReadingRow = { id: string; top: number; height: number };
type ReaderGeometry = { top: number; height: number; max: number; rows: ReadingRow[] };

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

/** Row geometry is relative to the current viewport, not the document.
 * Preserve the first visible message; when already inside a long row,
 * preserve the approximate fraction read even if its wrapping changes. */
export function captureReadingAnchor({ top, height, max, rows }: ReaderGeometry): ChatReadingAnchor {
  if (max - top <= 2) return { kind: 'end' };
  const progress = max > 0 ? clamp(top / max, 0, 1) : 0;
  const index = rows.findIndex(row => row.height > 0 && row.top + row.height > 0 && row.top < height);
  if (index < 0) return { kind: 'reading', progress, neighbours: [] };
  const row = rows[index]!;
  const neighbours: string[] = [];
  // If the particular message is deleted concurrently, prefer its nearest
  // surviving successor, then predecessor. Do not restore an old raw scrollTop.
  for (let distance = 1; distance <= 3; distance++) {
    for (const neighbour of [rows[index + distance], rows[index - distance]]) {
      if (neighbour) neighbours.push(neighbour.id);
    }
  }
  return {
    kind: 'reading', progress, neighbours,
    message: { id: row.id, offset: Math.max(0, row.top), clipped: clamp(-row.top / row.height, 0, 1) },
  };
}

export function readingAnchorTarget(anchor: ChatReadingAnchor, geometry: ReaderGeometry): number {
  if (anchor.kind === 'end') return geometry.max;
  const message = anchor.message;
  if (message) {
    const row = geometry.rows.find(row => row.id === message.id && row.height > 0);
    if (row) {
      return clamp(geometry.top + row.top + row.height * message.clipped - message.offset, 0, geometry.max);
    }
  }
  for (const id of anchor.neighbours) {
    const row = geometry.rows.find(row => row.id === id && row.height > 0);
    if (row) return clamp(geometry.top + row.top, 0, geometry.max);
  }
  return clamp(geometry.max * anchor.progress, 0, geometry.max);
}

function geometryOf(container: HTMLElement): ReaderGeometry {
  const origin = container.getBoundingClientRect().top + container.clientTop;
  const rows = Array.from(container.querySelectorAll<HTMLElement>('[data-chat-reading-anchor]'), row => {
    const rect = row.getBoundingClientRect();
    return { id: row.getAttribute('data-chat-reading-anchor')!, top: rect.top - origin, height: rect.height };
  });
  return { top: container.scrollTop, height: container.clientHeight,
    max: Math.max(0, container.scrollHeight - container.clientHeight), rows };
}

export function captureChatReadingAnchor(container: HTMLElement): ChatReadingAnchor {
  return captureReadingAnchor(geometryOf(container));
}

export function restoreChatReadingAnchor(container: HTMLElement, anchor: ChatReadingAnchor) {
  container.scrollTo({ top: readingAnchorTarget(anchor, geometryOf(container)), behavior: 'instant' });
}
