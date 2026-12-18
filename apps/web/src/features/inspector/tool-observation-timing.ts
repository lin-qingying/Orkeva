import type { NodeInputManifest } from '@orkeva/shared';

type Handoff = NodeInputManifest['handoffs'][number];
type SavedTextHandoff = { turn: number; adapterReturned: boolean };

export type RecordedToolObservationTiming =
  | { state: 'unknown' }
  | { state: 'anchored'; afterTurn: number; nextSaved?: SavedTextHandoff };

const isTurn = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

/** These are only the local records for this attempt, never a transport receipt. */
export function recordedToolObservationTiming(
  recordedAfterTurn: number | undefined, handoffs: readonly Handoff[] | undefined,
): RecordedToolObservationTiming {
  if (!isTurn(recordedAfterTurn) || !Array.isArray(handoffs)) return { state: 'unknown' };
  const turns = new Map<number, SavedTextHandoff>();
  let highestSavedTurn = 0;
  for (const handoff of handoffs) {
    // The runner does not mix native image handoffs and textual tool observations in one attempt.
    if (!handoff || handoff.adapter !== 'text' || handoff.edgeFormat !== 'xml'
      || !isTurn(handoff.turn) || typeof handoff.adapterReturned !== 'boolean' || turns.has(handoff.turn)) {
      return { state: 'unknown' };
    }
    const { turn, adapterReturned } = handoff;
    turns.set(turn, { turn, adapterReturned });
    highestSavedTurn = Math.max(highestSavedTurn, turn);
  }
  // Tool results are appended only after the corresponding local textual reply.
  if (!turns.get(recordedAfterTurn)?.adapterReturned) return { state: 'unknown' };

  let nextSaved: SavedTextHandoff | undefined;
  for (const entry of turns.values()) {
    // A non-returning handoff cannot have a later handoff in this sequential runner loop.
    if (!entry.adapterReturned && entry.turn < highestSavedTurn) return { state: 'unknown' };
    if (entry.turn > recordedAfterTurn && (!nextSaved || entry.turn < nextSaved.turn)) nextSaved = entry;
  }
  return nextSaved ? { state: 'anchored', afterTurn: recordedAfterTurn, nextSaved }
    : { state: 'anchored', afterTurn: recordedAfterTurn };
}
