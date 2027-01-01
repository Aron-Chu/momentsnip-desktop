import { formatOfState } from '../features/quickEditor/formats.js';
import {
  isHookSegment, outputTimeToSourceTime, segmentOutputSpans, sourceRangeToOutputRanges, sourceTimeToOutputTimes, totalOutputDuration,
  type EditorEffect, type QuickEditorState, type SilenceRegion, type TimelineSegment,
} from '../features/quickEditor/model.js';

/**
 * What changed between two versions of an edit, one fact per change. Every time in it is a time in the
 * version before, the one somebody was looking at when they asked. Nothing here reads words, so it can
 * check what a request did without trusting the code that did it.
 */
export type Fact =
  | { kind: 'cut' | 'back' | 'mute' | 'unmute'; from: number; to: number }
  | { kind: 'speed'; from: number; to: number; rate: number | string }
  | { kind: 'add' | 'drop' | 'alter'; what: string; words?: string; from: number; to: number; how?: string }
  | { kind: 'set'; what: string; was: string; now: string };

const round = (n: number): number => Number(n.toFixed(2));
const plays = (state: QuickEditorState): TimelineSegment[] => state.segments.filter((s) => !isHookSegment(s));
const rateOf = (s: TimelineSegment): number | string => (s.ramp ? `${s.ramp} ramp` : round(s.speed));

/** What is left of a range of footage once these pieces are taken out of it. */
function without(range: SilenceRegion, pieces: readonly TimelineSegment[]): SilenceRegion[] {
  let left = [range];
  for (const p of pieces) left = left.flatMap((r) => [{ start: r.start, end: Math.min(r.end, p.sourceStart) }, { start: Math.max(r.start, p.sourceEnd), end: r.end }]).filter((r) => r.end - r.start > 0.011);
  return left;
}

/** Footage a range names, as times in this edit, with pieces that touch joined up. */
function timesOf(state: QuickEditorState, ranges: readonly SilenceRegion[]): SilenceRegion[] {
  const only = { ...state, segments: state.segments.map((s) => (isHookSegment(s) ? { ...s, sourceEnd: s.sourceStart } : s)) };
  return joined(ranges.flatMap((r) => sourceRangeToOutputRanges(state.segments.some(isHookSegment) ? only : state, r.start, r.end)));
}
function joined(ranges: SilenceRegion[]): SilenceRegion[] {
  const all: SilenceRegion[] = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    const last = all[all.length - 1];
    if (last && r.start - last.end < 0.02) last.end = Math.max(last.end, r.end);
    else all.push({ ...r });
  }
  return all;
}

/** Where a moment of the new version plays in the old one. An end belongs to the moment just before it. */
function wasAt(before: QuickEditorState, after: QuickEditorState, t: number, isEnd = false): number {
  const total = totalOutputDuration(after);
  if (isEnd && t > total - 0.02) {
    const last = plays(before)[plays(before).length - 1];
    const end = plays(after)[plays(after).length - 1];
    if (last && end && Math.abs(last.sourceEnd - end.sourceEnd) < 0.02) return totalOutputDuration(before);
  }
  const source = outputTimeToSourceTime(after, isEnd ? Math.max(0, t - 0.004) : t).sourceTime;
  const back = sourceTimeToOutputTimes(before, source);
  return back.length ? back[back.length - 1] + (isEnd ? 0.004 : 0) : t;
}

const nameOf = (e: EditorEffect): string => (e.type === 'fx' ? e.fx ?? 'fx' : e.type);

export function editFacts(before: QuickEditorState, after: QuickEditorState): Fact[] {
  const facts: Fact[] = [];
  if (before === after) return facts;
  const [had, has] = [plays(before), plays(after)];
  if (before.segments !== after.segments) {
    for (const [kind, now, then, state] of [['cut', has, had, before], ['back', had, has, after]] as const) {
      const gone = then.flatMap((s) => without({ start: s.sourceStart, end: s.sourceEnd }, now));
      // Footage that came back has no time in the old version, so it keeps its time in the clip.
      for (const r of kind === 'cut' ? timesOf(state, gone) : joined(gone)) facts.push({ kind, from: round(r.start), to: round(r.end) });
    }
    const changed = (differ: (a: TimelineSegment, b: TimelineSegment) => boolean, pick: (b: TimelineSegment) => string): Map<string, SilenceRegion[]> => {
      const by = new Map<string, SilenceRegion[]>();
      for (const a of had) for (const b of has) {
        const [start, end] = [Math.max(a.sourceStart, b.sourceStart), Math.min(a.sourceEnd, b.sourceEnd)];
        if (end - start > 0.011 && differ(a, b)) by.set(pick(b), [...(by.get(pick(b)) ?? []), { start, end }]);
      }
      return by;
    };
    for (const [rate, ranges] of changed((a, b) => rateOf(a) !== rateOf(b), (b) => String(rateOf(b)))) for (const r of timesOf(before, ranges)) facts.push({ kind: 'speed', from: round(r.start), to: round(r.end), rate: Number.isNaN(Number(rate)) ? rate : Number(rate) });
    for (const [muted, ranges] of changed((a, b) => a.muted !== b.muted, (b) => (b.muted ? 'mute' : 'unmute'))) for (const r of timesOf(before, ranges)) facts.push({ kind: muted as 'mute' | 'unmute', from: round(r.start), to: round(r.end) });
    const [hookWas, hookNow] = [before, after].map((s) => s.segments.some(isHookSegment));
    if (hookWas !== hookNow) facts.push({ kind: 'set', what: 'opening hook', was: hookWas ? 'on' : 'off', now: hookNow ? 'on' : 'off' });
    const joins = (s: QuickEditorState) => [...new Set(s.segments.slice(1).map((x) => x.transitionIn ?? 'none'))].sort().join('+') || 'none';
    if (joins(before) !== joins(after)) facts.push({ kind: 'set', what: 'transitions', was: joins(before), now: joins(after) });
  }
  const spans = segmentOutputSpans(before);
  const kept = (from: number, to: number) => {
    const played = spans.length ? has.some((s) => { const src = [outputTimeToSourceTime(before, from + 0.01).sourceTime, outputTimeToSourceTime(before, Math.max(from, to - 0.01)).sourceTime]; return src.some((x) => x >= s.sourceStart && x < s.sourceEnd); }) : false;
    return played;
  };
  for (const e of after.effects) {
    const old = before.effects.find((x) => x.id === e.id);
    const [from, to] = [round(wasAt(before, after, e.start)), round(wasAt(before, after, e.type === 'freeze_frame' ? e.start : e.start + e.duration, e.type !== 'freeze_frame'))];
    const what = nameOf(e);
    const long = e.type === 'freeze_frame' ? { how: `for ${round(e.duration)}` } : {};
    if (!old) facts.push({ kind: 'add', what, ...(e.label ? { words: e.label } : {}), from, to, ...long });
    else {
      const how = [
        ...(old.label !== e.label ? [`“${old.label ?? ''}” to “${e.label ?? ''}”`] : []),
        ...(nameOf(old) !== what ? [`${nameOf(old)} to ${what}`] : []),
        ...(Math.abs(old.start - from) > 0.06 && before.segments === after.segments ? [`moved from ${round(old.start)}`] : []),
        ...(Math.abs(old.duration - e.duration) > 0.06 && before.segments === after.segments ? [`lasted ${round(old.duration)}, lasts ${round(e.duration)}`] : []),
        ...(Math.abs(old.intensity - e.intensity) > 0.005 ? [e.intensity > old.intensity ? 'stronger' : 'softer'] : []),
      ];
      if (how.length) facts.push({ kind: 'alter', what, ...(e.label ? { words: e.label } : {}), from, to, how: how.join(', ') });
    }
  }
  for (const e of before.effects) if (!after.effects.some((x) => x.id === e.id) && kept(e.start, e.start + e.duration)) facts.push({ kind: 'drop', what: nameOf(e), ...(e.label ? { words: e.label } : {}), from: round(e.start), to: round(e.start + e.duration) });
  for (const [was, now, kind] of [[before.audio.sfxCues, after.audio.sfxCues, 'add'], [after.audio.sfxCues, before.audio.sfxCues, 'drop']] as const) {
    for (const c of now) if (!was.some((x) => x.id === c.id) && (kind === 'add' || kept(c.time, c.time + 0.02))) { const t = round(kind === 'add' ? wasAt(before, after, c.time) : c.time); facts.push({ kind, what: `sound ${c.kind}`, from: t, to: t }); }
  }
  for (const s of after.stickers) if (!before.stickers.some((x) => x.id === s.id)) facts.push({ kind: 'add', what: 'sticker', words: s.name, from: round(s.start), to: round(s.end) });
  for (const s of before.stickers) if (!after.stickers.some((x) => x.id === s.id) && kept(s.start, s.end)) facts.push({ kind: 'drop', what: 'sticker', words: s.name, from: round(s.start), to: round(s.end) });
  for (const l of after.captions.lines) {
    const old = before.captions.lines.find((x) => x.id === l.id);
    if (!old) facts.push({ kind: 'add', what: 'caption', words: l.text, from: round(l.start), to: round(l.end) });
    else if (old.text !== l.text && before.segments === after.segments) facts.push({ kind: 'alter', what: 'caption', words: l.text, from: round(l.start), to: round(l.end), how: `“${old.text}” to “${l.text}”` });
  }
  for (const l of before.captions.lines) if (!after.captions.lines.some((x) => x.id === l.id) && kept(l.start, l.end)) facts.push({ kind: 'drop', what: 'caption', words: l.text, from: round(l.start), to: round(l.end) });
  const set = (what: string, was: unknown, now: unknown) => { if (JSON.stringify(was) !== JSON.stringify(now)) facts.push({ kind: 'set', what, was: String(was ?? 'none'), now: String(now ?? 'none') }); };
  set('shape', before.aspect, after.aspect);
  const frames = [before, after].map((s) => formatOfState(s) ?? s.layoutMode);
  set('frame', ...(frames as [string, string]));
  if (frames[0] === frames[1]) {
    const boxes = (s: QuickEditorState) => [s.camRect, s.gameRect, s.camSplitRatio, s.pipScale].flatMap((x) => (typeof x === 'number' ? [x] : Object.values(x))).map((n) => round(n)).join(' ');
    // Another shape moves the boxes by itself.
    if (before.aspect === after.aspect) set('framing', boxes(before), boxes(after));
  }
  set('look', before.colorLook, after.colorLook);
  for (const key of ['exposure', 'contrast', 'saturation', 'vignette', 'grain'] as const) set(key, before.adjust[key], after.adjust[key]);
  set('frames a second', before.fps, after.fps);
  set('headline', before.hookHeadline, after.hookHeadline);
  for (const [name, key] of [['captions on', 'enabled'], ['caption style', 'style'], ['caption font', 'font'], ['caption size', 'fontSize'], ['caption color', 'highlightColor'], ['caption height', 'yRatio'], ['swearing hidden', 'profanityMask'], ['bleep', 'bleep']] as const) set(name, before.captions[key], after.captions[key]);
  set('volume', Math.round(before.audio.masterVolume * 100), Math.round(after.audio.masterVolume * 100));
  set('evened loudness', before.audio.normalize, after.audio.normalize);
  set('voice', before.audio.voiceFx, after.audio.voiceFx);
  set('clearer voice', before.audio.voiceBoost, after.audio.voiceBoost);
  set('music', before.audio.music?.name, after.audio.music?.name);
  if (before.audio.music && after.audio.music) for (const key of ['volume', 'fadeIn', 'fadeOut', 'loop', 'duckUnderVoice'] as const) set(`music ${key}`, before.audio.music[key], after.audio.music[key]);
  return facts;
}

const n = (x: number): string => String(Number(x.toFixed(1)));
/** “cut 0-3”, “speed 2x 4-8”, “add big_title “Wow” 3-5”, “set look none > noir” */
export function factText(f: Fact): string {
  if (f.kind === 'set') return `set ${f.what} ${f.was || 'none'} > ${f.now || 'none'}`;
  if (f.kind === 'speed') return `speed ${f.rate}${typeof f.rate === 'number' ? 'x' : ''} ${n(f.from)}-${n(f.to)}`;
  if (f.kind === 'add' || f.kind === 'drop' || f.kind === 'alter') return `${f.kind} ${f.what}${f.words ? ` “${f.words}”` : ''} ${n(f.from)}${n(f.to) === n(f.from) ? '' : `-${n(f.to)}`}${f.how ? ` (${f.how})` : ''}`;
  return `${f.kind} ${n(f.from)}-${n(f.to)}`;
}
