// Clip Deck: rhythm pads, beat snapping, the ready checks and the platform safe
// zones. Pure functions over the editor state, so the page and tests share them.
import {
  CAPTION_SAFE_ZONE,
  addEffectSafe,
  clamp,
  cutOutputRanges,
  headlineSpot,
  isHookSegment,
  nextEditorId,
  outputTimeToSourceTime,
  segmentOutputSpans,
  sourceRangeToOutputRanges,
  sourceTimeToOutputTimes,
  followFreezes,
  retimeSegments,
  splitSegmentAt,
  totalOutputDuration,
} from './model.js';
import type {
  EditorEffect,
  NormalizedRect,
  PadHit,
  PadKind,
  QuickEditorState,
  SfxCue,
  SfxKind,
  SilenceRegion,
  SpeedRampId,
  TimelineSegment,
} from './model.js';

/* ---------- Beats ---------- */

/** Source-time beats where they play in the edit, earliest first. */
export function outputBeats(state: Pick<QuickEditorState, 'segments' | 'effects'>, sourceBeats: number[]): number[] {
  return sourceBeats.flatMap((b) => sourceTimeToOutputTimes(state, b)).sort((a, b) => a - b);
}

/** How far a tap reaches for a beat, in seconds. */
export const BEAT_REACH = 1;

/** The nearest beat within reach of t, or t itself when none is that close. */
export function snapToBeat(beats: number[], t: number, reach = BEAT_REACH): number {
  let best = t;
  let gap = reach;
  for (const b of beats) {
    const d = Math.abs(b - t);
    if (d <= gap) {
      best = b;
      gap = d;
    }
  }
  return best;
}

/* ---------- Dead air ---------- */

/** Quiet stretches still in the edit: how many, and how many seconds they play for. */
export function deadAirLeft(
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
  silences: SilenceRegion[],
): { gaps: number; seconds: number } {
  let gaps = 0;
  let seconds = 0;
  for (const r of silences) {
    const len = sourceRangeToOutputRanges(state, r.start, r.end).reduce((sum, p) => sum + p.end - p.start, 0);
    if (len > 0.05) {
      gaps += 1;
      seconds += len;
    }
  }
  return { gaps, seconds };
}

/** Zap asks first when the cut is more than 1/ZAP_CONFIRM_PARTS of the clip. */
export const ZAP_CONFIRM_PARTS = 3;

/** True when cutting `cutSeconds` would remove more than a third of a clip that plays `outputSeconds`. */
export function zapNeedsConfirm(cutSeconds: number, outputSeconds: number): boolean {
  // Divide rather than multiply by 1/3, so a cut of exactly a third never asks.
  return cutSeconds > outputSeconds / ZAP_CONFIRM_PARTS;
}

/* ---------- Zap: the gaps close on the strip ---------- */

/** What Zap cut from and to, so the strip can close the gaps, and Undo open them again. */
export type ZapPair = { gaps: QuickEditorState; cut: QuickEditorState };

/** Stands for an edit's cuts. History keeps copies, so an undone edit matches by this, not by identity. */
export function cutsKey(state: Pick<QuickEditorState, 'segments'>): string {
  return state.segments.map((s) => `${s.id}:${s.sourceStart}:${s.sourceEnd}:${s.speed}:${s.ramp ?? ''}`).join('|');
}

export type Gap = { start: number; end: number };

/** The quiet stretches Zap cuts, in output time of the edit that still has them: sorted, merged, inside the clip. */
export function zapGaps(
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
  silences: SilenceRegion[],
  total: number,
): Gap[] {
  const ranges = silences
    .flatMap((r) => sourceRangeToOutputRanges(state, r.start, r.end))
    .map((r) => ({ start: clamp(r.start, 0, total), end: clamp(r.end, 0, total) }))
    .filter((r) => r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const merged: Gap[] = [];
  for (const r of ranges) {
    const last = merged[merged.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else merged.push({ ...r });
  }
  return merged;
}

/** Cut the same output spans the strip highlights, including timed items on every track. */
export function cutQuietGaps(state: QuickEditorState, silences: SilenceRegion[]): QuickEditorState {
  const cut = cutOutputRanges(state, zapGaps(state, silences, totalOutputDuration(state)));
  return cut === state ? state : { ...cut, selectedSegmentId: cut.segments[0]?.id ?? null };
}

/** Effects inputs refer to the original source. Intersect with the current
 * edit so an unchanged input never restores an already removed quiet edge. */
export function trimKeptFootage(state: QuickEditorState, start: number, end: number): QuickEditorState {
  const from = clamp(start, 0, Math.max(0, state.sourceDuration - 0.2));
  const to = clamp(end, from + 0.2, state.sourceDuration);
  const outside = [{ start: 0, end: from }, { start: to, end: state.sourceDuration }];
  return cutOutputRanges(state, zapGaps(state, outside, totalOutputDuration(state)));
}

/** Seconds of gap before time u, counting the part of a gap u sits in. */
function gapBefore(gaps: Gap[], u: number): number {
  let sum = 0;
  for (const g of gaps) {
    if (g.start >= u) break;
    sum += Math.min(u, g.end) - g.start;
  }
  return sum;
}

/**
 * Where time u of the edit with gaps sits along the strip, as a share of its
 * width, p of the way from that edit (0) to the edit with the gaps cut (1).
 */
export function zapShare(gaps: Gap[], total: number, p: number, u: number): number {
  const kept = Math.max(1e-6, total - gapBefore(gaps, total));
  const from = u / total;
  const to = (u - gapBefore(gaps, u)) / kept;
  return from + (to - from) * p;
}

/** The time of the edit with gaps that sits at share s of the strip: zapShare backwards. */
export function zapTimeAt(gaps: Gap[], total: number, p: number, s: number): number {
  const stops = [0, ...gaps.flatMap((g) => [g.start, g.end]), total];
  let prevU = stops[0];
  let prevX = zapShare(gaps, total, p, prevU);
  for (let i = 1; i < stops.length; i++) {
    const u = stops[i];
    const x = zapShare(gaps, total, p, u);
    // A gap closed all the way has no width: the time after it is the one on show.
    if (s <= x && x - prevX > 1e-9) return prevU + ((s - prevX) / (x - prevX)) * (u - prevU);
    prevU = u;
    prevX = x;
  }
  return total;
}

/** Where time t of the cut edit sits in the edit that still has its gaps. */
export function timeWithGaps(gaps: Gap[], t: number): number {
  let u = t;
  for (const g of gaps) {
    if (g.start > u) break;
    u += g.end - g.start;
  }
  return u;
}

/* ---------- Pads ---------- */

export const PAD_LABELS: Record<PadKind, string> = {
  zoom: 'Zoom',
  freeze: 'Freeze',
  boom: 'Boom',
  split: 'Split',
  speed: 'Slow-mo',
};

/** The Speed pad steps a stretch through slow-mo, then turbo, then back to normal. */
const RAMP_LABELS: Partial<Record<SpeedRampId, string>> = { hero: 'Slow-mo', montage: 'Turbo' };

/** Half the stretch around the beat that the Speed pad ramps. */
export const SPEED_WINDOW = 0.5;

export type PadResult = { state: QuickEditorState; note: string | null };

function effect(type: EditorEffect['type'], start: number, duration: number, intensity: number, label?: string): EditorEffect {
  return { id: nextEditorId('fx'), type, start, duration, intensity, target: 'both', label };
}

function cue(kind: SfxKind, time: number, volume: number): SfxCue {
  return { id: nextEditorId('sfx'), kind, time: Math.max(0, Number(time.toFixed(3))), volume };
}

function withHit(
  state: QuickEditorState,
  pad: PadKind,
  effects: EditorEffect[],
  cues: SfxCue[],
  segmentId: string | null = null,
): QuickEditorState {
  const hit: PadHit = {
    id: nextEditorId('pad'),
    pad,
    effectIds: effects.map((e) => e.id),
    sfxIds: cues.map((c) => c.id),
    segmentId,
  };
  return {
    ...state,
    effects: [...state.effects, ...effects],
    audio: { ...state.audio, sfxCues: [...state.audio.sfxCues, ...cues] },
    padHits: [...state.padHits, hit],
  };
}

/** One pad tap at output time `at` (already snapped to a beat). */
export function hitPad(state: QuickEditorState, pad: PadKind, at: number, calloutLabel = 'CLUTCH'): PadResult {
  const t = clamp(at, 0, Math.max(0, totalOutputDuration(state) - 0.05));

  if (pad === 'zoom') {
    return { state: withHit(state, pad, [effect('zoom_punch', t, 0.45, 1.25)], [cue('whoosh', t - 0.12, 0.8)]), note: null };
  }

  if (pad === 'freeze') {
    const effects = [effect('freeze_frame', t, 1, 1), effect('callout', t, 1, 1, calloutLabel.trim() || 'CLUTCH')];
    return { state: followFreezes(state, withHit(state, pad, effects, [cue('riser', t - 0.55, 0.75)])), note: null };
  }

  if (pad === 'boom') {
    const effects = [effect('shake', t, 0.35, 0.75)];
    const flash = addEffectSafe(state.effects, { type: 'flash', start: t, duration: 0.14, intensity: 0.65, target: 'both' });
    if (!flash.error) effects.push(flash.effects[flash.effects.length - 1]);
    const note = flash.error ? 'Flash skipped: one flash a second keeps the clip safe for photosensitive viewers.' : null;
    return { state: withHit(state, pad, effects, [cue('bass_boom', t, 0.85)]), note };
  }

  if (pad === 'split') {
    const split = splitSegmentAt(state.segments, state.effects, t);
    if (!split.createdSegmentId) return { state, note: 'Too close to a cut to split here.' };
    const next = { ...retimeSegments(state, split.segments).state, selectedSegmentId: split.createdSegmentId };
    return { state: withHit(next, pad, [], [], split.createdSegmentId), note: null };
  }

  // Speed
  const seg = outputTimeToSourceTime(state, t).segment;
  if (!seg) return { state, note: 'Nothing plays here to change the speed of.' };
  if (isHookSegment(seg)) return { state, note: 'The hook keeps its speed. Tap again after it.' };

  if (seg.ramp === 'hero' || seg.ramp === 'montage') {
    const ramp: SpeedRampId | null = seg.ramp === 'hero' ? 'montage' : null;
    const segments = state.segments.map((s) => (s.id === seg.id ? { ...s, ramp } : s));
    const known = state.padHits.some((h) => h.pad === 'speed' && h.segmentId === seg.id);
    const next = retimeSegments(state, segments).state;
    if (!ramp) {
      const padHits = state.padHits.filter((h) => !(h.pad === 'speed' && h.segmentId === seg.id));
      return { state: { ...next, padHits }, note: null };
    }
    return { state: known ? next : withHit(next, pad, [], [], seg.id), note: null };
  }

  // Cut a stretch around the beat, then slow it down.
  let next = state;
  let beat = t;
  for (const side of [-SPEED_WINDOW, SPEED_WINDOW]) {
    const split = splitSegmentAt(next.segments, next.effects, beat + side);
    if (!split.createdSegmentId) continue;
    const retimed = retimeSegments(next, split.segments);
    next = retimed.state;
    beat = retimed.at(beat);
  }
  const middle = outputTimeToSourceTime(next, beat).segment ?? seg;
  next = retimeSegments(next, next.segments.map((s) => (s.id === middle.id ? { ...s, ramp: 'hero' as const } : s))).state;
  return { state: withHit({ ...next, selectedSegmentId: middle.id }, pad, [], [], middle.id), note: null };
}

export type Spark = { id: string; pad: PadKind; label: string; at: number };

/** The pad taps whose edits are still in the clip, where they land in output time. */
export function sparksOf(state: QuickEditorState): Spark[] {
  const effectStart = new Map(state.effects.map((e) => [e.id, e.start]));
  const cueTime = new Map(state.audio.sfxCues.map((c) => [c.id, c.time]));
  const index = new Map(state.segments.map((s, i) => [s.id, i]));
  const spans = segmentOutputSpans(state);
  const sparks: Spark[] = [];
  for (const hit of state.padHits) {
    if (hit.pad === 'split' || hit.pad === 'speed') {
      const i = hit.segmentId ? index.get(hit.segmentId) : undefined;
      if (i === undefined) continue;
      if (hit.pad === 'split') {
        if (i > 0) sparks.push({ id: hit.id, pad: hit.pad, label: PAD_LABELS.split, at: spans[i].start });
        continue;
      }
      const ramp = state.segments[i].ramp;
      const label = ramp ? RAMP_LABELS[ramp] : undefined;
      if (label) sparks.push({ id: hit.id, pad: hit.pad, label, at: (spans[i].start + spans[i].end) / 2 });
      continue;
    }
    const effectAt = hit.effectIds.map((id) => effectStart.get(id)).find((t) => t !== undefined);
    const cueAt = hit.sfxIds.map((id) => cueTime.get(id)).find((t) => t !== undefined);
    const at = effectAt ?? cueAt;
    if (at !== undefined) sparks.push({ id: hit.id, pad: hit.pad, label: PAD_LABELS[hit.pad], at });
  }
  return sparks.sort((a, b) => a.at - b.at);
}

/** Puts a split back together, when nothing has changed either side of it since. */
function joinAt(segments: TimelineSegment[], id: string | null): TimelineSegment[] {
  const i = segments.findIndex((s) => s.id === id);
  if (i <= 0) return segments;
  const prev = segments[i - 1];
  const seg = segments[i];
  const joinable =
    Math.abs(prev.sourceEnd - seg.sourceStart) < 1e-3 &&
    prev.speed === seg.speed &&
    prev.muted === seg.muted &&
    !prev.ramp &&
    !seg.ramp &&
    !seg.transitionIn &&
    !isHookSegment(prev) &&
    !isHookSegment(seg);
  if (!joinable) return segments;
  return [...segments.slice(0, i - 1), { ...prev, sourceEnd: seg.sourceEnd }, ...segments.slice(i + 1)];
}

/** Takes one pad tap back out of the clip. */
export function removePadHit(state: QuickEditorState, hitId: string): QuickEditorState {
  const hit = state.padHits.find((h) => h.id === hitId);
  if (!hit) return state;
  const padHits = state.padHits.filter((h) => h.id !== hitId);
  if (hit.pad === 'speed') {
    const segments = state.segments.map((s) => (s.id === hit.segmentId ? { ...s, ramp: null } : s));
    return { ...retimeSegments(state, segments).state, padHits };
  }
  if (hit.pad === 'split') {
    const segments = joinAt(state.segments, hit.segmentId);
    const keep = segments.some((s) => s.id === state.selectedSegmentId);
    return { ...state, padHits, segments, selectedSegmentId: keep ? state.selectedSegmentId : (segments[0]?.id ?? null) };
  }
  const fx = new Set(hit.effectIds);
  const cues = new Set(hit.sfxIds);
  return followFreezes(state, {
    ...state,
    padHits,
    effects: state.effects.filter((e) => !fx.has(e.id)),
    audio: { ...state.audio, sfxCues: state.audio.sfxCues.filter((c) => !cues.has(c.id)) },
  });
}

/* ---------- Platform safe zones ---------- */

export type SafeZone = 'off' | 'tiktok' | 'shorts' | 'reels';
export type Platform = Exclude<SafeZone, 'off'>;
export type ZoneBand = NormalizedRect & { name: 'top bar' | 'buttons' | 'description' };

// shortcut: hand-measured from three short-video apps' 9:16 players in late 2026, and
// the apps move their buttons; re-measure when a creator reports a covered caption.
// The keys are internal ids; the page never names an app, and its guide is the union.
export const ZONES: Record<Platform, ZoneBand[]> = {
  tiktok: [
    { name: 'top bar', x: 0, y: 0, w: 1, h: 0.07 },
    { name: 'buttons', x: 0.86, y: 0.38, w: 0.14, h: 0.42 },
    { name: 'description', x: 0, y: 0.8, w: 1, h: 0.2 },
  ],
  shorts: [
    { name: 'top bar', x: 0, y: 0, w: 1, h: 0.06 },
    { name: 'buttons', x: 0.85, y: 0.45, w: 0.15, h: 0.38 },
    { name: 'description', x: 0, y: 0.83, w: 1, h: 0.17 },
  ],
  reels: [
    { name: 'top bar', x: 0, y: 0, w: 1, h: 0.07 },
    { name: 'buttons', x: 0.86, y: 0.5, w: 0.14, h: 0.32 },
    { name: 'description', x: 0, y: 0.82, w: 1, h: 0.18 },
  ],
};

/**
 * The optional screen guide: each band as wide as any of the measured apps
 * draws it. Approximate by nature, so the page says roughly.
 */
export const GUIDE_BANDS: ZoneBand[] = (['top bar', 'buttons', 'description'] as const).map((name) => {
  const bands = Object.values(ZONES).map((list) => list.find((b) => b.name === name)!);
  const x = Math.min(...bands.map((b) => b.x));
  const y = Math.min(...bands.map((b) => b.y));
  const right = Math.max(...bands.map((b) => b.x + b.w));
  const bottom = Math.max(...bands.map((b) => b.y + b.h));
  return { name, x, y, w: right - x, h: bottom - y };
});

/** Where the demo chat burst sits: left of the buttons, above the description. */
export const CHAT_BURST_BOX: NormalizedRect = { x: 0.05, y: 0.46, w: 0.56, h: 0.26 };

type Placed = { what: string; box: NormalizedRect; stickerId?: string };

/** Everything drawn over the video that a platform's buttons could cover, in 9:16 shares. */
export function overlayBoxes(state: QuickEditorState): Placed[] {
  const placed: Placed[] = [];
  const { captions } = state;
  if (captions.enabled && captions.lines.length > 0) {
    // As the renderer places them: centred inside the caption box, two rows tall at most.
    const f = clamp(captions.fontSize, 28, 110) / 1920;
    const y = clamp(captions.yRatio, CAPTION_SAFE_ZONE.topRatio + f, CAPTION_SAFE_ZONE.bottomRatio - f);
    const x = CAPTION_SAFE_ZONE.leftRatio;
    placed.push({ what: 'The caption', box: { x, y: y - 1.24 * f, w: CAPTION_SAFE_ZONE.rightRatio - x, h: 2.48 * f } });
  }
  if (state.effects.some((e) => e.type === 'callout')) {
    placed.push({ what: 'The callout', box: { x: 0.2, y: 0.16, w: 0.6, h: 0.04 } });
  }
  if (state.hookHeadline.trim()) {
    const { centre, maxWidth, maxLines } = headlineSpot(state, 1080, 1920);
    const h = maxLines > 2 ? 0.18 : 0.13;
    placed.push({ what: 'The headline', box: { x: (1 - maxWidth) / 2, y: centre - h / 2, w: maxWidth, h } });
  }
  if (state.chatBurstAt !== null) placed.push({ what: 'The chat burst', box: CHAT_BURST_BOX });
  for (const stk of state.stickers) {
    // shortcut: treats every sticker as square; read the image size if a tall one slips past.
    const w = clamp(stk.scale, 0.08, 0.65);
    const h = (w * 9) / 16;
    placed.push({ what: 'A sticker', box: { x: stk.x - w / 2, y: stk.y - h / 2, w, h }, stickerId: stk.id });
  }
  return placed;
}

function overlaps(a: NormalizedRect, b: NormalizedRect): boolean {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0.005 && h > 0.005;
}

export type SafeZoneIssue = { what: string; platform: Platform; band: ZoneBand['name']; stickerId?: string };

/** The first overlay a platform would cover: the chosen platform, or all three when off. */
export function safeZoneIssue(state: QuickEditorState, zone: SafeZone): SafeZoneIssue | null {
  if (state.aspect !== '9:16') return null;
  const platforms: Platform[] = zone === 'off' ? ['tiktok', 'shorts', 'reels'] : [zone];
  for (const item of overlayBoxes(state)) {
    for (const platform of platforms) {
      const band = ZONES[platform].find((b) => overlaps(item.box, b));
      if (band) return { what: item.what, platform, band: band.name, stickerId: item.stickerId };
    }
  }
  return null;
}

/** Moves a sticker to the clear middle of the frame. */
export function moveStickerClear(state: QuickEditorState, stickerId: string): QuickEditorState {
  return {
    ...state,
    stickers: state.stickers.map((s) => (s.id === stickerId ? { ...s, x: 0.45, y: 0.32 } : s)),
  };
}

/* ---------- Demo chat burst ---------- */

/** Made-up chat for the demo burst. No real viewer wrote these; the burst says so on screen. */
export const DEMO_CHAT: ReadonlyArray<{ name: string; text: string }> = [
  { name: 'demo_viewer_1', text: 'NO WAY' },
  { name: 'demo_viewer_2', text: 'he did NOT see that' },
  { name: 'demo_viewer_3', text: 'clip it clip it' },
  { name: 'demo_viewer_4', text: 'W' },
  { name: 'demo_viewer_5', text: 'insane timing' },
];

/** The burst: one message every 0.35 s, gone after this long. */
export const CHAT_BURST_SECONDS = 3.2;
export const CHAT_BURST_STEP = 0.35;
