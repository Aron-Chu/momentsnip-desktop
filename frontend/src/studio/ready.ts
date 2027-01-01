import { cutQuietGaps, deadAirLeft, moveStickerClear, safeZoneIssue, zapNeedsConfirm } from '../features/quickEditor/deck.js';
import {
  addEffectSafe, cutOutputRange, cutOutputRanges, followFreezes, nextEditorId, segmentOutputSpans, sourceRangeToOutputRanges, sourceTimeToOutputTimes, totalOutputDuration,
  type EditorEffect, type OutputAspect, type QuickEditorState, type SilenceRegion,
} from '../features/quickEditor/model.js';
import { COMBOS, fxSpec, type ComboSpec, type FxSpec } from '../features/quickEditor/fx/catalog.js';
import type { FixId } from './checks.js';
import type { SfxKind } from '../features/quickEditor/fx/sounds.js';

const ZOOM_SECONDS = 1.4;

/** Where the loudest kept moment plays now. */
export function loudestNow(state: QuickEditorState, loudest: number | null): number | null {
  if (loudest === null) return null;
  return sourceTimeToOutputTimes(state, loudest)[0] ?? null;
}

/** The zoom already sitting on the loudest moment, if there is one. */
export function zoomOnLoudest(state: QuickEditorState, loudest: number | null): EditorEffect | undefined {
  const at = loudestNow(state, loudest);
  if (at === null) return undefined;
  return state.effects.find((e) => e.type === 'zoom_punch' && Math.abs(e.start - at) < 0.75);
}

export function withLoudZoom(state: QuickEditorState, loudest: number | null, on: boolean): QuickEditorState {
  const found = zoomOnLoudest(state, loudest);
  if (!on) return found ? { ...state, effects: state.effects.filter((e) => e !== found) } : state;
  const at = loudestNow(state, loudest);
  if (found || at === null) return state;
  const total = totalOutputDuration(state);
  const duration = Math.min(ZOOM_SECONDS, total);
  const start = Math.max(0, Math.min(at, total - duration));
  return {
    ...state,
    effects: [...state.effects, { id: nextEditorId('fx'), type: 'zoom_punch', start, duration, intensity: 0.6, target: 'both' }],
  };
}

/** An edge this close to a pause moves to it, so the part kept doesn't start or stop in the middle of a word. */
const NEAR = 0.8;
/** With a shortest length to keep to, an edge can go further to find its pause. */
const REACH = 1.2;

/**
 * Keeps about this many seconds around the loudest moment: more of what led up to it than of what came after.
 * With `least`, a place where something was cut out already counts as a pause, and what is left is never shorter than that.
 */
export function keepAround(state: QuickEditorState, loudest: number | null, seconds: number, silences: SilenceRegion[], least = 0): QuickEditorState {
  const at = loudestNow(state, loudest);
  const total = totalOutputDuration(state);
  if (at === null || total <= seconds + (least ? REACH * 2 : silences.length ? seconds * 0.15 : 0.05)) return state;
  const near = (edge: number, ends: number[]): number => ends.filter((t) => Math.abs(t - edge) <= (least ? REACH : NEAR))
    .sort((a, b) => Math.abs(a - edge) - Math.abs(b - edge))[0] ?? edge;
  const from = Math.max(0, Math.min(at + 0.5 - seconds * 0.6, total - seconds));
  const pauses = silences.flatMap((s) => sourceRangeToOutputRanges(state, s.start, s.end));
  const joins = least ? segmentOutputSpans(state).slice(1).map((s) => s.start) : [];
  // With no pauses given, the length asked for is exact.
  const edge = (t: number) => (silences.length ? [t] : []);
  let start = near(from, [...edge(0), ...joins.filter((t) => t <= at), ...pauses.map((p) => p.end).filter((t) => t <= at)]);
  let end = near(from + seconds, [...edge(total), ...joins.filter((t) => t >= at + 1), ...pauses.map((p) => p.start).filter((t) => t >= Math.min(at + 1, total))]);
  if (end - start < least) [start, end] = [from, from + seconds];
  return cutOutputRanges(state, [{ start: 0, end: start }, { start: end, end: total }].filter((r) => r.end - r.start > 0.01));
}

/** How far over the usual level the loudest second has to be before it is a moment, in dB. */
const STANDS_OUT = 3;

/** The loudest second is hardly louder than the rest, so there is no big moment to find. */
export function isSteady(samples: Float32Array, rate: number, ranges: ReadonlyArray<{ start: number; end: number }>): boolean {
  const levels: number[] = [];
  const size = Math.round(rate);
  for (const { start, end } of ranges) {
    for (let from = Math.round(start * rate); from + size <= Math.min(samples.length, Math.round(end * rate)); from += size >> 1) {
      let sum = 0;
      // One sample in eight is plenty to tell loud from quiet.
      for (let i = from; i < from + size; i += 8) sum += samples[i] * samples[i];
      levels.push(Math.sqrt((sum * 8) / size));
    }
  }
  const top = Math.max(0, ...levels);
  // Silence between the sounds isn't what they are measured against.
  const sounds = levels.filter((level) => level > top / 100).sort((a, b) => a - b);
  if (top < 1e-4 || !sounds.length) return true;
  return 20 * Math.log10(top / sounds[sounds.length >> 1]) < STANDS_OUT;
}

/** Lifts captions, and moves stickers, out from under the apps' own buttons. */
export function clearOfButtons(state: QuickEditorState): QuickEditorState {
  let next = state;
  for (let i = 0; i <= state.stickers.length; i += 1) {
    const issue = safeZoneIssue(next, 'off');
    if (!issue) return next;
    if (issue.stickerId) next = moveStickerClear(next, issue.stickerId);
    else if (issue.what === 'The caption') {
      for (const yRatio of [0.72, 0.68, 0.62]) {
        const lifted = { ...next, captions: { ...next.captions, yRatio } };
        const still = safeZoneIssue(lifted, 'off');
        if (!still || still.what !== 'The caption' || yRatio === 0.62) { next = lifted; break; }
      }
    } else return next;
  }
  return next;
}

export type Ready = { state: QuickEditorState; done: string[]; left: string[] };

/** What it did, as what it will do. */
const WILL: Record<string, string> = {
  Added: 'Add', Brought: 'Bring', Centered: 'Center', Changed: 'Change', Evened: 'Even', Faded: 'Fade', Filled: 'Fill', Hid: 'Hide', Kept: 'Keep', Made: 'Make',
  Moved: 'Move', Muted: 'Mute', Removed: 'Remove', Showed: 'Show', Slowed: 'Slow', Sped: 'Speed', Took: 'Take', Turned: 'Turn', Zoomed: 'Zoom',
};
export const willDo = (did: string): string => did.replace(/^[A-Z][a-z]+\b/, (w) => WILL[w] ?? w);

/**
 * One tap from a raw clip to a first draft. It only does what it can prove from the clip: it never
 * guesses where a camera is, and never takes out more than a third without being asked.
 */
export function makeReady(
  start: QuickEditorState, found: { silences: SilenceRegion[]; loudest: number | null }, shape: OutputAspect = '9:16',
): Ready {
  const done: string[] = [];
  const left: string[] = [];
  let state = start;
  if (state.aspect !== shape) {
    state = { ...state, aspect: shape };
    done.push(shape === '9:16' ? 'Made it tall' : shape === '1:1' ? 'Made it square' : 'Made it wide');
  }
  const quiet = deadAirLeft(state, found.silences).seconds;
  if (quiet >= 0.3) {
    const long = totalOutputDuration(state);
    if (zapNeedsConfirm(quiet, long)) left.push(`${quiet.toFixed(1)} s is quiet. That is over a third of the clip, so it’s still in.`);
    else {
      state = cutQuietGaps(state, found.silences);
      done.push(`Cut ${(long - totalOutputDuration(state)).toFixed(1)} s of quiet`);
    }
  }
  const zoomed = withLoudZoom(state, found.loudest, true);
  if (zoomed !== state) {
    state = zoomed;
    done.push('Zoomed on the loudest moment');
  }
  if (state.captions.lines.length && !state.captions.enabled) {
    state = { ...state, captions: { ...state.captions, enabled: true } };
    done.push('Turned the captions on');
  } else if (!state.captions.lines.length) left.push('There are no captions yet.');
  const clear = clearOfButtons(state);
  if (clear !== state) {
    state = clear;
    done.push('Moved text clear of the apps’ buttons');
  }
  if (!state.audio.normalize) {
    state = { ...state, audio: { ...state.audio, normalize: true } };
    done.push('Evened out the loudness');
  }
  return { state, done, left };
}

/* ---------- Library ---------- */

export function addFx(state: QuickEditorState, spec: FxSpec, at: number): { state: QuickEditorState; error: string | null } {
  const total = totalOutputDuration(state);
  const duration = Math.min(spec.seconds, total);
  const { effects, error } = addEffectSafe(state.effects, {
    type: 'fx', fx: spec.id, start: Math.max(0, Math.min(at, total - duration)), duration,
    intensity: spec.amount, target: 'both', ...(spec.label ? { label: spec.label } : {}),
  });
  return error ? { state, error } : { state: followFreezes(state, { ...state, effects }), error: null };
}

export function addCombo(state: QuickEditorState, combo: ComboSpec, at: number): { state: QuickEditorState; error: string | null } {
  const total = totalOutputDuration(state);
  let effects = state.effects;
  for (const [id, delay, seconds, label] of combo.fx) {
    const spec = fxSpec(id);
    if (!spec || at + delay >= total) continue;
    const words = label ?? spec.label;
    const next = addEffectSafe(effects, {
      type: 'fx', fx: id, start: at + delay, duration: Math.min(seconds ?? spec.seconds, total - at - delay),
      intensity: spec.amount, target: 'both', ...(words ? { label: words } : {}),
    });
    if (next.error) return { state, error: next.error };
    effects = next.effects;
  }
  if (effects === state.effects) return { state, error: 'There isn’t room for that here. Move the playhead back a little.' };
  const sfxCues = [...state.audio.sfxCues, ...combo.sounds.filter(([, delay]) => at + delay < total).map(([kind, delay, volume]) => ({
    id: nextEditorId('sfx'), kind: kind as SfxKind, time: at + delay, volume: volume ?? 0.85,
  }))];
  return { state: followFreezes(state, { ...state, effects, audio: { ...state.audio, sfxCues } }), error: null };
}

export const comboSpec = (id: string): ComboSpec | undefined => COMBOS.find((c) => c.id === id);

/** What a check can put right by itself, and what to call it. Null for one that needs the person. */
export function quickFix(id: FixId, state: QuickEditorState, silences: readonly SilenceRegion[]): { text: string; state: QuickEditorState } | null {
  if (id === 'clear') return { text: 'Moved clear of the apps’ buttons', state: clearOfButtons(state) };
  if (id === 'quiet') return { text: 'Cut the quiet', state: cutQuietGaps(state, [...silences]) };
  if (id === 'loudness') return { text: 'Loudness evened out', state: { ...state, audio: { ...state.audio, normalize: true } } };
  if (id === 'captions') return { text: 'Captions on', state: { ...state, captions: { ...state.captions, enabled: true } } };
  if (id === 'rate') return { text: 'Plays at 60 frames a second', state: { ...state, fps: 60 } };
  if (id === 'size') return { text: 'Captions made bigger', state: { ...state, captions: { ...state.captions, fontSize: 56 } } };
  if (id === 'opening') {
    const first = state.segments[0];
    const quiet = silences.find((s) => s.start <= first.sourceStart + 0.05 && s.end > first.sourceStart);
    // A little air before the first sound, so a word doesn't start clipped.
    if (quiet) return { text: 'Starts on the sound', state: cutOutputRange(state, 0, Math.max(0, (quiet.end - 0.08 - first.sourceStart) / first.speed)) };
  }
  return null;
}
