import { segmentOutputSpans, sourceTimeToOutputTimes, totalOutputDuration, type QuickEditorState } from '../features/quickEditor/model.js';

/**
 * Where a moment of the clip plays in one version of it. When that version cut the moment out, it is the
 * nearest one that was kept, and `away` says how far off that is.
 */
export function momentIn(state: QuickEditorState, source: number): { time: number; away: number } {
  const [found] = sourceTimeToOutputTimes(state, source);
  if (found !== undefined) return { time: found, away: 0 };
  const total = totalOutputDuration(state);
  const spans = segmentOutputSpans(state);
  let best = { time: 0, away: Infinity };
  state.segments.forEach((segment, i) => {
    const before = segment.sourceStart - source;
    const after = source - segment.sourceEnd;
    // Just inside the end, or it would already be the first frame of what comes next.
    const near = before >= 0 ? { time: spans[i].start, away: before } : { time: Math.max(spans[i].start, spans[i].end - 0.04), away: Math.max(0, after) };
    if (near.away < best.away) best = near;
  });
  const away = Number.isFinite(best.away) && best.away > 0.05 ? best.away : 0;
  return { time: Math.max(0, Math.min(best.time, total)), away };
}
