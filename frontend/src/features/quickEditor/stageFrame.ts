/**
 * The Stage view's framing, trim and caption edits, as plain functions over the
 * one edit the renderer and the exporter read. Nothing here draws or guesses:
 * the game frame shown on the source is the part the renderer really crops, and
 * a trim moves the clip's own segments, so preview, review and the file agree.
 */
import {
  clamp,
  cutOutputRanges,
  getOutputDimensions,
  isHookSegment,
  nextEditorId,
  outputTimeToSourceTime,
  segmentOutputDuration,
  segmentOutputSpans,
  sourceRangeToOutputRanges,
  sourceTimeToOutputTimes,
  stackedBands,
  totalOutputDuration,
} from './model.js';
import type { CaptionLine, NormalizedRect, QuickEditorState } from './model.js';

/**
 * Width over height of the output band the game crop fills, or null when the
 * whole picture is kept (nothing is cropped).
 */
export function gameBandAspect(
  state: Pick<QuickEditorState, 'aspect' | 'layoutMode' | 'camSplitRatio' | 'hudRect'>,
  sourceAspect: number,
): number | null {
  const { width, height } = getOutputDimensions(state.aspect);
  switch (state.layoutMode) {
    case 'blur_fit':
      return null;
    case 'fill_crop':
    case 'pip_corner':
      return width / height;
    default: {
      const band = stackedBands(state, height, width, sourceAspect).game;
      return band.h > 0 ? width / band.h : null;
    }
  }
}

/**
 * The part of the source the renderer shows in the game band, as a share of the
 * source: the game box cover-fitted to the band's shape about its centre and kept
 * inside the frame, as canvasRenderer's drawCoverSourceRect does at zoom 1.
 */
export function visibleGameRect(state: QuickEditorState, sourceAspect: number): NormalizedRect | null {
  const band = gameBandAspect(state, sourceAspect);
  if (band === null || !(sourceAspect > 0)) return null;
  const r = state.gameRect;
  const rx = clamp(r.x, 0, 0.94);
  const ry = clamp(r.y, 0, 0.94);
  const rw = clamp(r.w, 0.05, 1);
  const rh = clamp(r.h, 0.05, 1);
  const boxAspect = (rw / rh) * sourceAspect;
  let w = rw;
  let h = rh;
  if (boxAspect > band) w = (rh * band) / sourceAspect;
  else h = (rw * sourceAspect) / band;
  const cx = rx + rw / 2;
  const cy = ry + rh / 2;
  return {
    x: clamp(cx - w / 2, 0, Math.max(0, 1 - w)),
    y: clamp(cy - h / 2, 0, Math.max(0, 1 - h)),
    w,
    h,
  };
}

/** Which way the game frame can slide, and where it sits along that way, 0–100. */
export function gamePan(rect: NormalizedRect): { axis: 'x' | 'y'; value: number } {
  const travelX = 1 - rect.w;
  const travelY = 1 - rect.h;
  const axis = travelX >= travelY ? 'x' : 'y';
  const travel = axis === 'x' ? travelX : travelY;
  const pos = axis === 'x' ? rect.x : rect.y;
  return { axis, value: travel > 1e-6 ? Math.round(clamp(pos / travel, 0, 1) * 100) : 50 };
}

/** Moves the game frame to (x, y) at the size the renderer shows it, so the crop is exact. */
export function placeGame(state: QuickEditorState, sourceAspect: number, x: number, y: number): QuickEditorState {
  const shown = visibleGameRect(state, sourceAspect);
  if (!shown) return state;
  const next = {
    x: clamp(x, 0, Math.max(0, 1 - shown.w)),
    y: clamp(y, 0, Math.max(0, 1 - shown.h)),
    w: shown.w,
    h: shown.h,
  };
  const r = state.gameRect;
  if (r.x === next.x && r.y === next.y && r.w === next.w && r.h === next.h) return state;
  return { ...state, gameRect: next };
}

/** Slides the game frame along its free axis to `percent` (0–100). */
export function withGamePan(state: QuickEditorState, sourceAspect: number, percent: number): QuickEditorState {
  const shown = visibleGameRect(state, sourceAspect);
  if (!shown) return state;
  const { axis } = gamePan(shown);
  const p = clamp(percent, 0, 100) / 100;
  return axis === 'x'
    ? placeGame(state, sourceAspect, (1 - shown.w) * p, shown.y)
    : placeGame(state, sourceAspect, shown.x, (1 - shown.h) * p);
}

/**
 * Sets the camera's share of a stacked frame and refits the game box to the new
 * band, keeping its height and centre, so the crop keeps the same footage in
 * view instead of zooming.
 */
export function withCamSplit(state: QuickEditorState, sourceAspect: number, split: number): QuickEditorState {
  const s = Number(clamp(split, 0.2, 0.6).toFixed(3));
  if (s === state.camSplitRatio) return state;
  const shown = visibleGameRect(state, sourceAspect);
  const next: QuickEditorState = { ...state, camSplitRatio: s };
  const band = gameBandAspect(next, sourceAspect);
  if (!shown || band === null || state.layoutMode === 'blur_fit') return next;
  let h = shown.h;
  let w = (h * band) / sourceAspect;
  if (w > 1) {
    w = 1;
    h = (w * sourceAspect) / band;
  }
  const cx = shown.x + shown.w / 2;
  const cy = shown.y + shown.h / 2;
  return {
    ...next,
    gameRect: {
      x: clamp(cx - w / 2, 0, Math.max(0, 1 - w)),
      y: clamp(cy - h / 2, 0, Math.max(0, 1 - h)),
      w,
      h,
    },
  };
}

/** Puts the framing back to a starting point: the game frame at `pan`, and on a stacked frame the split. */
export function resetFraming(
  state: QuickEditorState,
  sourceAspect: number,
  start: { pan: number; split: number },
): QuickEditorState {
  let next = state;
  if (state.layoutMode === 'stacked_cam_top' || state.layoutMode === 'stacked_game_top') {
    next = withCamSplit(next, sourceAspect, start.split);
  }
  const band = gameBandAspect(next, sourceAspect);
  if (band !== null) {
    // The largest box of the band's shape, full height where the source is wide enough.
    let h = 1;
    let w = (h * band) / sourceAspect;
    if (w > 1) {
      w = 1;
      h = (w * sourceAspect) / band;
    }
    next = { ...next, gameRect: { x: (1 - w) / 2, y: (1 - h) / 2, w, h } };
    next = withGamePan(next, sourceAspect, start.pan);
  }
  return next;
}

/* ---------- Trim ---------- */

function mainSegments(state: Pick<QuickEditorState, 'segments'>) {
  const main = state.segments.filter((seg) => !isHookSegment(seg));
  return main.length > 0 ? main : state.segments;
}

/** The source span the clip keeps, from its first kept moment to its last (a hook teaser aside). */
export function trimRange(state: Pick<QuickEditorState, 'segments' | 'sourceDuration'>): { start: number; end: number } {
  const main = mainSegments(state);
  if (main.length === 0) return { start: 0, end: state.sourceDuration };
  return {
    start: Math.min(...main.map((s) => s.sourceStart)),
    end: Math.max(...main.map((s) => s.sourceEnd)),
  };
}

/** Moves every output-time item at or after `from` by `delta` seconds. */
function shiftOutputItems(state: QuickEditorState, from: number, delta: number): QuickEditorState {
  if (Math.abs(delta) < 1e-6) return state;
  const at = (t: number) => (t >= from - 1e-6 ? t + delta : t);
  return {
    ...state,
    effects: state.effects.map((eff) => (eff.start >= from - 1e-6 ? { ...eff, start: eff.start + delta } : eff)),
    captions: {
      ...state.captions,
      lines: state.captions.lines.map((line) => ({
        ...line,
        start: at(line.start),
        end: at(line.end),
        words: line.words?.map((w) => ({ ...w, start: at(w.start), end: at(w.end) })),
      })),
    },
    stickers: state.stickers.map((stk) => ({ ...stk, start: at(stk.start), end: at(stk.end) })),
    audio: { ...state.audio, sfxCues: state.audio.sfxCues.map((cue) => ({ ...cue, time: at(cue.time) })) },
    chatBurstAt: state.chatBurstAt === null ? null : at(state.chatBurstAt),
  };
}

/** Lengthens one segment to a new source edge, moving what plays after it along. */
function extendSegment(state: QuickEditorState, segId: string, edge: 'start' | 'end', to: number): QuickEditorState {
  const index = state.segments.findIndex((s) => s.id === segId);
  if (index < 0) return state;
  const seg = state.segments[index];
  const grown = edge === 'start' ? { ...seg, sourceStart: to } : { ...seg, sourceEnd: to };
  const span = segmentOutputSpans(state)[index];
  const delta = segmentOutputDuration(grown) - segmentOutputDuration(seg);
  const segments = state.segments.map((s, i) => (i === index ? grown : s));
  // Taken from the start, everything from the segment on plays later; from the end, what follows it.
  const shifted = shiftOutputItems(state, edge === 'start' ? span.start : span.end, delta);
  return { ...shifted, segments };
}

/**
 * Trims the clip to the source span [start, end]: footage outside it is cut the
 * way any cut is (captions, effects and stickers follow their moments), and a
 * span wider than the clip's lengthens its first or last kept segment.
 */
export function withTrim(state: QuickEditorState, start: number, end: number, minSeconds = 0.5): QuickEditorState {
  const dur = state.sourceDuration;
  const cur = trimRange(state);
  const min = Math.min(minSeconds, dur);
  let s = clamp(start, 0, dur);
  let e = clamp(end, 0, dur);
  if (e - s < min) {
    if (Math.abs(s - cur.start) > 1e-6) s = Math.max(0, e - min);
    else e = Math.min(dur, s + min);
  }
  // Cutting every segment is intentionally a no-op in the timeline. For a
  // disjoint replacement, extend the nearest source edge first so the remap
  // keeps the requested footage and evicts timed items on the old span.
  let next = state;
  const disjoint = s >= cur.end || e <= cur.start;
  if (disjoint && state.segments.length && e > s) {
    const main = mainSegments(state);
    if (s >= cur.end) {
      const last = main.reduce((a, b) => (b.sourceEnd > a.sourceEnd ? b : a));
      next = extendSegment(state, last.id, 'end', e);
    } else {
      const first = main.reduce((a, b) => (b.sourceStart < a.sourceStart ? b : a));
      next = extendSegment(state, first.id, 'start', s);
    }
  }
  const cuts = [
    ...(s > cur.start + 1e-4 ? sourceRangeToOutputRanges(next, cur.start, s) : []),
    ...(e < cur.end - 1e-4 ? sourceRangeToOutputRanges(next, e, cur.end) : []),
  ];
  if (cuts.length > 0) next = cutOutputRanges(next, cuts);
  if (disjoint) return next;
  if (s < cur.start - 1e-4) {
    const main = mainSegments(next);
    const first = main.reduce((a, b) => (b.sourceStart < a.sourceStart ? b : a));
    next = extendSegment(next, first.id, 'start', s);
  }
  if (e > cur.end + 1e-4) {
    const main = mainSegments(next);
    const last = main.reduce((a, b) => (b.sourceEnd > a.sourceEnd ? b : a));
    next = extendSegment(next, last.id, 'end', e);
  }
  return next;
}

/* ---------- Time ---------- */

/** The source moment that plays at output time t. */
export function sourceAt(state: Pick<QuickEditorState, 'segments' | 'effects'>, outputTime: number): number {
  return outputTimeToSourceTime(state, outputTime).sourceTime;
}

/**
 * The output time that plays source moment `source`: its main play (a hook copy
 * plays first, so the last match), or the nearest kept moment after it when it
 * was cut, or the end.
 */
export function outputAtSource(state: QuickEditorState, source: number): number {
  const times = sourceTimeToOutputTimes(state, source);
  if (times.length > 0) return times[times.length - 1];
  const spans = segmentOutputSpans(state);
  let best: { gap: number; t: number } | null = null;
  state.segments.forEach((seg, i) => {
    if (isHookSegment(seg)) return;
    const gap = seg.sourceStart >= source ? seg.sourceStart - source : source - seg.sourceEnd;
    const t = seg.sourceStart >= source ? spans[i].start : spans[i].end;
    if (gap >= 0 && (best === null || gap < best.gap)) best = { gap, t };
  });
  const found = best as { gap: number; t: number } | null;
  return found ? found.t : totalOutputDuration(state);
}

/* ---------- Captions ---------- */

/** The caption line at output time t, or the next one, or the last; null when there are none. */
export function captionLineAt(state: Pick<QuickEditorState, 'captions'>, t: number): CaptionLine | null {
  const lines = [...state.captions.lines].sort((a, b) => a.start - b.start);
  if (lines.length === 0) return null;
  return lines.find((l) => t >= l.start && t <= l.end) ?? lines.find((l) => l.start > t) ?? lines[lines.length - 1];
}

/**
 * Sets one caption line's words. With no line, typed words become one line over
 * the whole clip; emptied, the line goes. Word timings stay when the word count
 * does; otherwise the renderer spreads the words over the line. `restore` is the
 * line as it was before this edit emptied it: typed into again, it comes back
 * with its own id and timing instead of spanning the clip.
 */
export function withCaptionText(
  state: QuickEditorState,
  lineId: string | null,
  text: string,
  restore?: CaptionLine | null,
): QuickEditorState {
  const clean = text.replace(/\s+/g, ' ');
  const line = lineId ? state.captions.lines.find((l) => l.id === lineId) : undefined;
  if (!line) {
    if (!clean.trim()) return state;
    const added: CaptionLine =
      restore && restore.id === lineId
        ? { ...restore, text: clean, words: undefined }
        : { id: nextEditorId('cap'), start: 0, end: totalOutputDuration(state), text: clean };
    const lines = [...state.captions.lines, added].sort((a, b) => a.start - b.start);
    return { ...state, captions: { ...state.captions, enabled: true, lines } };
  }
  if (!clean.trim()) {
    return { ...state, captions: { ...state.captions, lines: state.captions.lines.filter((l) => l.id !== line.id) } };
  }
  if (line.text === clean) return state;
  const tokens = clean.trim().split(' ');
  const words =
    line.words && line.words.length === tokens.length
      ? line.words.map((w, i) => ({ ...w, text: tokens[i] }))
      : undefined;
  return {
    ...state,
    captions: {
      ...state.captions,
      lines: state.captions.lines.map((l) => (l.id === line.id ? { ...l, text: clean, words } : l)),
    },
  };
}

/** Clock text for the Stage: 0:01.7, 1:02.4. */
export function stageClock(seconds: number): string {
  const tenths = Math.max(0, Math.round(seconds * 10));
  const m = Math.floor(tenths / 600);
  const s = Math.floor((tenths % 600) / 10);
  return `${m}:${String(s).padStart(2, '0')}.${tenths % 10}`;
}

/** Seconds from a typed time: 4.9, 4,9 s, 0:04.9 or 1:02. Null when it reads as no time at all. */
export function typedSeconds(text: string): number | null {
  const parts = /^(?:(\d+):)?(\d+(?:[.,]\d*)?|[.,]\d+)\s*s?$/i.exec(text.trim());
  if (!parts) return null;
  const seconds = Number(parts[2].replace(',', '.'));
  return parts[1] === undefined ? seconds : seconds < 60 ? Number(parts[1]) * 60 + seconds : null;
}
