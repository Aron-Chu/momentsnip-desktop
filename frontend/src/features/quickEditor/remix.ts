import { applyFormat, type WallState } from './formats.js';
import {
  addHookTeaser, clamp, cutOutputRange, isHookSegment, totalOutputDuration,
  type QuickEditorState, type SilenceRegion,
} from './model.js';
import { gamePan, stageClock, visibleGameRect, withCamSplit, withCaptionText, withGamePan } from './stageFrame.js';

export const REMIXES = [
  { id: 'whole', name: 'Whole picture', hint: 'Full width' },
  { id: 'crop', name: 'Crop to fill', hint: 'You pick what stays' },
  { id: 'split', name: 'Split view', hint: 'Camera above' },
  { id: 'caption', name: 'Caption first', hint: 'Bold text' },
  { id: 'pace', name: 'Tight pacing', hint: 'Shorter pause' },
  { id: 'opener', name: 'Highlight opener', hint: 'One-second intro' },
] as const;

export type Remix = typeof REMIXES[number]['id'];
export type RemixInputs = {
  pan: number;
  split: number;
  text: string;
  title: string;
  start: number | null;
  pad: number;
};

export type Variant = {
  state: QuickEditorState;
  hint: string;
  disabled?: string;
  needs?: string;
  focus?: number;
};

export function initialInputs(state: QuickEditorState, wall: WallState, aspect: number): RemixInputs {
  const shown = visibleGameRect(applyFormat(state, wall, 'gameplay'), aspect);
  return {
    pan: shown ? gamePan(shown).value : 50,
    split: Math.round((wall.sizes.cam_top ?? state.camSplitRatio) * 100),
    text: '', title: '', start: null, pad: 120,
  };
}

// Preserve manual cuts and audio choices. Never put previously trimmed or muted
// footage back at the front, or move a ramp, transition or profanity mask.
function timingGuard(state: QuickEditorState): string | undefined {
  const [segment] = state.segments;
  if (state.segments.length !== 1 || isHookSegment(segment) || segment.ramp || segment.speed !== 1 || segment.transitionIn)
    return 'Use one normal-speed shot.';
  if (state.effects.length || state.stickers.length || state.audio.sfxCues.length || state.audio.music ||
      state.chatBurstAt !== null || state.padHits.length || state.captions.bleep || state.hookHeadline)
    return 'Try before timed effects or audio edits.';
}

/** Only shorten an interior pause. Both sides must have audible material, and
 * the candidate must not overlap a timed caption. The longest safe gap wins. */
function quietGap(state: QuickEditorState, gaps: SilenceRegion[], pad: number) {
  const [segment] = state.segments;
  let best: SilenceRegion | undefined;
  for (const gap of gaps) {
    if (gap.start < segment.sourceStart + 0.2 || gap.end > segment.sourceEnd - 0.2) continue;
    const start = gap.start - segment.sourceStart + pad / 1000;
    const end = gap.end - segment.sourceStart - pad / 1000;
    const overlaps = (entry: SilenceRegion) => entry.start < end && entry.end > start;
    if (!(end - start >= 0.15) || state.captions.lines.some(line => overlaps(line) || line.words?.some(overlaps))) continue;
    if (!best || end - start > best.end - best.start) best = { start, end };
  }
  return best;
}

export function makeRemix(
  id: Remix, state: QuickEditorState, wall: WallState, aspect: number, options: RemixInputs,
  hasAudio: boolean, rawSilences: SilenceRegion[],
): Variant {
  const unavailable = (disabled: string): Variant => ({ state, hint: disabled, disabled });
  const duration = totalOutputDuration(state);
  switch (id) {
    case 'whole': {
      const current = state.layoutMode === 'blur_fit' && !state.hudRect;
      return {
        state: current ? state : applyFormat(state, wall, 'blur'),
        hint: 'Keep the entire shot with a soft background where needed.',
        needs: current ? 'Already using this framing.' : undefined,
      };
    }
    case 'crop': {
      const fill = applyFormat(state, wall, 'gameplay');
      const rect = visibleGameRect(fill, aspect);
      if (!rect || (rect.w >= 0.9999 && rect.h >= 0.9999)) return unavailable('Already fills this frame.');
      const next = withGamePan(fill, aspect, options.pan);
      const current = state.layoutMode === next.layoutMode && gamePan(rect).value === options.pan && !state.hudRect;
      return {
        state: current ? state : next,
        hint: 'Slide the crop to pick a fixed focus for the whole shot.',
        needs: current ? 'Move the crop to make a change.' : undefined,
      };
    }
    case 'split': {
      if (!wall.hasCam) return unavailable('Set Camera on top first.');
      const next = withCamSplit(applyFormat(state, wall, 'cam_top'), aspect, options.split / 100);
      const current = state.layoutMode === next.layoutMode && state.camSplitRatio === next.camSplitRatio && !state.hudRect;
      return {
        state: current ? state : next,
        hint: 'Check the camera above the main shot. Adjust both regions in the editor.',
        needs: current ? 'Adjust camera height to make a change.' : undefined,
      };
    }
    case 'caption': {
      const existing = state.captions.lines.length > 0;
      const text = options.text.trim();
      if (!existing && !text) return { state, hint: 'Add a line across the clip.', needs: 'Enter caption text.' };
      const next = existing ? state : withCaptionText(state, null, text);
      const current = existing && state.captions.enabled && state.captions.style === 'bar';
      return {
        state: current ? state : { ...next, captions: { ...next.captions, enabled: true, style: 'bar' } },
        hint: existing ? 'Give each timed caption a dark backing. Words and timing stay intact.' : 'One high-contrast caption across the clip.',
        focus: next.captions.lines[0].start,
        needs: current ? 'Already using this caption style.' : undefined,
      };
    }
    case 'pace': {
      if (!hasAudio || state.segments[0]?.muted || state.audio.masterVolume <= 0) return unavailable('Needs source sound.');
      const reason = timingGuard(state);
      if (reason) return unavailable(reason);
      // A shorter pause can need less padding. A nearby caption can need more.
      if (![80, 120, 200, 300].some(pad => quietGap(state, rawSilences, pad)))
        return unavailable('No clear pause inside the shot.');
      const gap = quietGap(state, rawSilences, clamp(options.pad, 80, 300));
      if (!gap) return { state, hint: 'No clear pause at this setting.', needs: 'Adjust the padding.' };
      const next = cutOutputRange(state, gap.start, gap.end);
      // cutOutputRange rebuilds text from words and drops very short lines.
      // No caption touches this gap, so only shift each timestamp after the cut.
      const shift = (t: number) => t < gap.end ? t : t - (gap.end - gap.start);
      const lines = state.captions.lines.map(line => ({
        ...line, start: shift(line.start), end: shift(line.end),
        words: line.words?.map(word => ({ ...word, start: shift(word.start), end: shift(word.end) })),
      }));
      return {
        state: { ...next, captions: { ...state.captions, lines } }, focus: Math.max(0, gap.start - 0.6),
        hint: 'Shorten one quiet gap from ' + stageClock(gap.start) + ' to ' + stageClock(gap.end) +
          '. Remove ' + (gap.end - gap.start).toFixed(2) + ' s. Check the cut before exporting.',
      };
    }
    case 'opener': {
      const reason = timingGuard(state);
      if (reason) return unavailable(reason);
      if (duration < 2) return unavailable('Needs at least two seconds.');
      const title = options.title.trim();
      const start = options.start;
      const hint = 'Repeat one selected second at the beginning with a title. The full edit follows.';
      if (start === null || !Number.isFinite(start) || start < 0 || start > duration - 1)
        return { state, hint, needs: 'Choose a highlight start.' };
      const next = addHookTeaser(state, state.segments[0].sourceStart + start);
      if (state.segments[0].muted) next.segments[0].muted = true;
      return { state: { ...next, hookHeadline: title }, hint, focus: 0, needs: title ? undefined : 'Enter an opening title.' };
    }
  }
}
