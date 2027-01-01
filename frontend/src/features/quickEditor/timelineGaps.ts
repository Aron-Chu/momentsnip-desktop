import type { SilenceRegion } from './model.js';

/** The least a finger needs, in pixels (WCAG 2.2, target size). */
export const PRESS = 24;

export interface GapBox { piece: SilenceRegion; left: number; before: number; wide: number; after: number }

/**
 * Where each quiet gap is drawn and pressed. A short gap is drawn as long as it is, with room
 * around it to press. Where two would share that room, each keeps its own side.
 */
export function gapBoxes(pieces: readonly SilenceRegion[], pps: number): GapBox[] {
  const boxes = pieces.filter((p) => (p.end - p.start) * pps >= 10).map((piece) => {
    const wide = (piece.end - piece.start) * pps;
    const room = Math.max(0, (PRESS - wide) / 2);
    return { piece, left: piece.start * pps - room, before: room, wide, after: room };
  });
  for (let i = 1; i < boxes.length; i += 1) {
    const a = boxes[i - 1];
    const b = boxes[i];
    const over = a.left + a.before + a.wide + a.after - b.left;
    if (over <= 0) continue;
    const fromA = Math.min(a.after, b.before > 0 ? over / 2 : over);
    const fromB = Math.min(b.before, over - fromA);
    a.after -= fromA; a.before += fromA; a.left -= fromA;
    b.before -= fromB; b.after += fromB; b.left += fromB;
  }
  return boxes;
}

/** The first stretch of a clip long enough for its label, in from the clip's edge. Null when a gap leaves no room. */
export function labelSpot(start: number, end: number, pieces: readonly SilenceRegion[], pps: number, need: number): number | null {
  let from = start;
  for (const p of [...pieces, { start: end, end }].sort((x, y) => x.start - y.start)) {
    if (p.end <= start || p.start > end) continue;
    if ((p.start - from) * pps >= need) return (from - start) * pps;
    from = Math.max(from, p.end);
  }
  return null;
}
