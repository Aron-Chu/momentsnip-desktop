import { rampOutputDuration, rampSourceOffsetAt, rampSpeedAtOutput } from './speedRamp.js';
import type { SpeedRampId } from './speedRamp.js';

import { fxSpec } from './fx/catalog.js';
import type { CaptionStyle, ColorLook, TransitionKind } from './fx/catalog.js';
import type { CaptionFont } from './captionFonts.js';
import type { SfxKind } from './fx/sounds.js';

export type { SpeedRampId };
/** The lists behind these live in fx/, with what draws or plays each one. */
export type { CaptionStyle, ColorLook, SfxKind, TransitionKind };

export type OutputAspect = '9:16' | '1:1' | '16:9';

export type LayoutMode =
  | 'stacked_cam_top'
  | 'stacked_game_top'
  | 'blur_fit'
  | 'fill_crop'
  | 'pip_corner';

export type NormalizedRect = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type ChannelLayoutPreset = {
  id: string;
  name: string;
  layoutMode: LayoutMode;
  camRect: NormalizedRect;
  gameRect: NormalizedRect;
  camSplitRatio: number;
  pipScale: number;
  /** Older presets have no HUD box. */
  hudRect?: NormalizedRect | null;
  /** Older presets have no caption look. */
  captionStyle?: CaptionStyle;
  captionFont?: CaptionFont;
  highlightColor?: string;
};

/** How long a segment takes to enter from the one before it. */
export const TRANSITION_SECONDS = 0.3;

export type TimelineSegment = {
  id: string;
  sourceStart: number;
  sourceEnd: number;
  speed: number;
  muted: boolean;
  /** A velocity ramp replaces the flat speed while set. */
  ramp?: SpeedRampId | null;
  transitionIn?: TransitionKind | null;
};

export type EffectType =
  | 'zoom_punch'
  | 'freeze_frame'
  | 'shake'
  | 'flash'
  | 'callout'
  /** One from the library in fx/catalog.ts, named by `fx`. */
  | 'fx';

export type EffectTarget = 'cam' | 'game' | 'both';

export type EditorEffect = {
  id: string;
  type: EffectType;
  start: number;
  duration: number;
  intensity: number;
  target: EffectTarget;
  label?: string;
  /** Which library effect, when `type` is 'fx'. Its intensity runs 0 to 1. */
  fx?: string;
};

export type StickerItem = {
  id: string;
  name: string;
  dataUrl: string;
  x: number;
  y: number;
  scale: number;
  start: number;
  end: number;
};

export type CaptionWord = {
  text: string;
  start: number;
  end: number;
};

export type CaptionLine = {
  id: string;
  start: number;
  end: number;
  text: string;
  words?: CaptionWord[];
  /** Index into SPEAKER_COLORS, picked by hand: browser Whisper has no diarisation. */
  speaker?: number;
};

/** Hand-picked speaker colours for squad clips; index 0 is the caption default. */
export const SPEAKER_COLORS = ['#ffffff', '#7cc4ff', '#ff9f7a', '#9be37c'];

export type CaptionConfig = {
  enabled: boolean;
  style: CaptionStyle;
  lines: CaptionLine[];
  profanityMask: boolean;
  /** Beep over masked words that carry word timings. */
  bleep: boolean;
  font: CaptionFont;
  fontSize: number;
  highlightColor: string;
  yRatio: number;
};

export type SfxCue = {
  id: string;
  kind: SfxKind;
  time: number;
  volume: number;
};

export type VoiceFxId = 'none' | 'comms_radio' | 'megaphone' | 'deep_bass' | 'reverb';

/** The decoded music lives outside state (history clones state); this is its settings. */
export type MusicBed = {
  /** Finds the decoded buffer; one per imported file, so two files sharing a name never collide. */
  id: string;
  name: string;
  volume: number;
  loop: boolean;
  fadeIn: number;
  fadeOut: number;
  /** Lower the music while the source voice is talking. */
  duckUnderVoice: boolean;
};

export type AudioConfig = {
  masterVolume: number;
  voiceBoost: boolean;
  autoDuckSfx: boolean;
  sfxCues: SfxCue[];
  /** Normalise the finished mix to -14 LUFS (ceiling -1 dBFS). */
  normalize: boolean;
  voiceFx: VoiceFxId;
  music: MusicBed | null;
};

export type PictureAdjust = {
  /** -1..1 each, 0 = untouched. */
  exposure: number;
  contrast: number;
  saturation: number;
  /** 0..1. */
  vignette: number;
  grain: number;
};

export const NEUTRAL_ADJUST: PictureAdjust = {
  exposure: 0,
  contrast: 0,
  saturation: 0,
  vignette: 0,
  grain: 0,
};

export type SilenceRegion = {
  start: number;
  end: number;
};

export type VibeBundleId = 'hype' | 'clutch_freeze' | 'velocity';

/** The five Clip Deck rhythm pads. */
export type PadKind = 'zoom' | 'freeze' | 'boom' | 'split' | 'speed';

/** One pad tap and the edits it made, so its spark on the beat strip can take them back. */
export type PadHit = {
  id: string;
  pad: PadKind;
  effectIds: string[];
  sfxIds: string[];
  /** Split: the segment the cut starts. Speed: the segment that ramps. */
  segmentId: string | null;
};

export type QuickEditorState = {
  sourceDuration: number;
  aspect: OutputAspect;
  fps: 30 | 60;
  layoutMode: LayoutMode;
  camRect: NormalizedRect;
  gameRect: NormalizedRect;
  /** Optional third crop (kill feed, minimap) shown as a strip in the stacked layouts. */
  hudRect: NormalizedRect | null;
  camSplitRatio: number;
  pipScale: number;
  segments: TimelineSegment[];
  effects: EditorEffect[];
  stickers: StickerItem[];
  colorLook: ColorLook;
  adjust: PictureAdjust;
  captions: CaptionConfig;
  audio: AudioConfig;
  /** Headline card shown over the hook teaser; empty shows none. */
  hookHeadline: string;
  selectedSegmentId: string | null;
  padHits: PadHit[];
  /** Output time the made-up demo chat burst starts; null shows none. */
  chatBurstAt: number | null;
};

export type EditorSnapshot = QuickEditorState;

export type UndoRedoHistory = {
  past: EditorSnapshot[];
  present: EditorSnapshot;
  future: EditorSnapshot[];
};

export const MAX_UNDO_HISTORY = 50;

export const DEFAULT_CAM_RECT: NormalizedRect = {
  x: 0.02,
  y: 0.03,
  w: 0.25,
  h: 0.26,
};

export const DEFAULT_GAME_RECT: NormalizedRect = {
  x: 0.14,
  y: 0.02,
  w: 0.72,
  h: 0.96,
};

export const DEFAULT_HUD_RECT: NormalizedRect = {
  x: 0.74,
  y: 0.03,
  w: 0.24,
  h: 0.2,
};

/** HUD strip height as a share of the output when the source size is unknown. */
export const HUD_BAND_SHARE = 0.16;
/** The HUD strip follows its box's shape, within these shares of the output height. */
export const HUD_BAND_MIN_SHARE = 0.08;
export const HUD_BAND_MAX_SHARE = 0.3;

export const CAPTION_SAFE_ZONE = {
  leftRatio: 65 / 1080,
  rightRatio: 888 / 1080,
  topRatio: 288 / 1920,
  bottomRatio: 1248 / 1920,
};

const PROFANITY_LIST = [
  'fuck',
  'fucking',
  'fucked',
  'fucker',
  'shit',
  'shitting',
  'bitch',
  'bitches',
  'asshole',
  'bastard',
  'damn',
  'crap',
  'dick',
  'pussy',
  'cunt',
];

let uidCounter = 1;

export function nextEditorId(prefix = 'qe'): string {
  uidCounter += 1;
  return `${prefix}-${uidCounter}`;
}

/** Ids brought back from a saved edit, so a new id never repeats one of them. */
export function reserveEditorIds(ids: Iterable<string>): void {
  for (const id of ids) {
    const n = Number(/-(\d+)$/.exec(id)?.[1]);
    if (Number.isSafeInteger(n) && n > uidCounter) uidCounter = n;
  }
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, value));
}

export function normalizeRect(rect: NormalizedRect, minSize = 0.06): NormalizedRect {
  const w = clamp(rect.w, minSize, 1);
  const h = clamp(rect.h, minSize, 1);
  const x = clamp(rect.x, 0, 1 - w);
  const y = clamp(rect.y, 0, 1 - h);
  return { x, y, w, h };
}

export function getOutputDimensions(aspect: OutputAspect): { width: number; height: number } {
  switch (aspect) {
    case '1:1':
      return { width: 1080, height: 1080 };
    case '16:9':
      return { width: 1920, height: 1080 };
    case '9:16':
    default:
      return { width: 1080, height: 1920 };
  }
}

/** Shapes this close count as the same: a 1% stretch can't be seen, and it saves a hairline of blur. */
const SAME_SHAPE_TOLERANCE = 0.01;

/**
 * Whether a source of this size already has the output's shape, so the whole
 * picture fills the frame exactly and goes out as it is, with no blur fill.
 */
export function fillsFrame(sourceW: number, sourceH: number, aspect: OutputAspect): boolean {
  if (!(sourceW > 0) || !(sourceH > 0)) return false;
  const { width, height } = getOutputDimensions(aspect);
  return Math.abs(sourceW / sourceH / (width / height) - 1) <= SAME_SHAPE_TOLERANCE;
}

export function createInitialEditorState(sourceDuration: number): QuickEditorState {
  const safeDuration = Math.max(0.1, sourceDuration);
  const firstSegmentId = nextEditorId('seg');
  return {
    sourceDuration: safeDuration,
    aspect: '9:16',
    fps: 30,
    layoutMode: 'stacked_cam_top',
    camRect: { ...DEFAULT_CAM_RECT },
    gameRect: { ...DEFAULT_GAME_RECT },
    hudRect: null,
    camSplitRatio: 0.36,
    pipScale: 0.3,
    segments: [
      {
        id: firstSegmentId,
        sourceStart: 0,
        sourceEnd: safeDuration,
        speed: 1,
        muted: false,
      },
    ],
    effects: [],
    stickers: [],
    colorLook: 'none',
    adjust: { ...NEUTRAL_ADJUST },
    captions: {
      enabled: true,
      style: 'pop',
      lines: [],
      profanityMask: true,
      bleep: false,
      font: 'standard',
      fontSize: 64,
      highlightColor: '#ffe600',
      yRatio: 0.56,
    },
    audio: {
      masterVolume: 1,
      voiceBoost: false,
      autoDuckSfx: true,
      sfxCues: [],
      normalize: true,
      voiceFx: 'none',
      music: null,
    },
    hookHeadline: '',
    selectedSegmentId: firstSegmentId,
    padHits: [],
    chatBurstAt: null,
  };
}

export function cloneEditorState(state: QuickEditorState): QuickEditorState {
  return {
    ...state,
    camRect: { ...state.camRect },
    gameRect: { ...state.gameRect },
    hudRect: state.hudRect ? { ...state.hudRect } : null,
    segments: state.segments.map((seg) => ({ ...seg })),
    effects: state.effects.map((eff) => ({ ...eff })),
    stickers: state.stickers.map((stk) => ({ ...stk })),
    adjust: { ...state.adjust },
    captions: {
      ...state.captions,
      lines: state.captions.lines.map((line) => ({
        ...line,
        words: line.words ? line.words.map((word) => ({ ...word })) : undefined,
      })),
    },
    audio: {
      ...state.audio,
      sfxCues: state.audio.sfxCues.map((cue) => ({ ...cue })),
      music: state.audio.music ? { ...state.audio.music } : null,
    },
    padHits: state.padHits.map((hit) => ({ ...hit, effectIds: [...hit.effectIds], sfxIds: [...hit.sfxIds] })),
  };
}

export function createHistory(initialState: QuickEditorState): UndoRedoHistory {
  return {
    past: [],
    present: cloneEditorState(initialState),
    future: [],
  };
}

export function pushHistoryState(
  history: UndoRedoHistory,
  nextState: QuickEditorState,
): UndoRedoHistory {
  const past = [...history.past, cloneEditorState(history.present)];
  const trimmedPast =
    past.length > MAX_UNDO_HISTORY ? past.slice(past.length - MAX_UNDO_HISTORY) : past;
  return {
    past: trimmedPast,
    present: cloneEditorState(nextState),
    future: [],
  };
}

export function undoHistory(history: UndoRedoHistory): UndoRedoHistory {
  if (history.past.length === 0) return history;
  const previous = history.past[history.past.length - 1];
  return {
    past: history.past.slice(0, -1),
    present: cloneEditorState(previous),
    future: [cloneEditorState(history.present), ...history.future].slice(0, MAX_UNDO_HISTORY),
  };
}

export function redoHistory(history: UndoRedoHistory): UndoRedoHistory {
  if (history.future.length === 0) return history;
  const [next, ...rest] = history.future;
  return {
    past: [...history.past, cloneEditorState(history.present)].slice(-MAX_UNDO_HISTORY),
    present: cloneEditorState(next),
    future: rest,
  };
}

export function segmentOutputDuration(seg: TimelineSegment): number {
  const raw = Math.max(0, seg.sourceEnd - seg.sourceStart);
  if (seg.ramp) return rampOutputDuration(seg.ramp, raw);
  return raw / clamp(seg.speed, 0.25, 4);
}

/** Source seconds into the segment after `localOut` output seconds of it. */
export function segmentSourceOffset(seg: TimelineSegment, localOut: number): number {
  const span = Math.max(0, seg.sourceEnd - seg.sourceStart);
  if (seg.ramp) return rampSourceOffsetAt(seg.ramp, span, localOut);
  return clamp(localOut * clamp(seg.speed, 0.25, 4), 0, span);
}

/** Output seconds into the segment where source offset `localSource` plays. */
export function segmentOutputOffset(seg: TimelineSegment, localSource: number): number {
  const span = Math.max(0, seg.sourceEnd - seg.sourceStart);
  const target = clamp(localSource, 0, span);
  if (!seg.ramp) return target / clamp(seg.speed, 0.25, 4);
  // The ramp's source offset grows monotonically with output time, so bisect.
  let lo = 0;
  let hi = segmentOutputDuration(seg);
  for (let i = 0; i < 40; i += 1) {
    const mid = (lo + hi) / 2;
    if (rampSourceOffsetAt(seg.ramp, span, mid) < target) lo = mid;
    else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Playback rate at `localOut` output seconds into the segment. */
export function segmentSpeedAt(seg: TimelineSegment, localOut: number): number {
  if (seg.ramp) {
    return rampSpeedAtOutput(seg.ramp, Math.max(0, seg.sourceEnd - seg.sourceStart), localOut);
  }
  return clamp(seg.speed, 0.25, 4);
}

export function baseSegmentsDuration(segments: TimelineSegment[]): number {
  let total = 0;
  for (const seg of segments) {
    total += segmentOutputDuration(seg);
  }
  return total;
}

export function getSortedFreezeEffects(
  effects: EditorEffect[],
  segments: TimelineSegment[],
): Array<{ effect: EditorEffect; outputStart: number; outputEnd: number }> {
  const baseDur = baseSegmentsDuration(segments);
  const rawFreezes = effects
    .filter((eff) => eff.type === 'freeze_frame' && eff.duration > 0.01)
    .slice()
    .sort((a, b) => a.start - b.start);

  const resolved: Array<{ effect: EditorEffect; outputStart: number; outputEnd: number }> = [];
  let addedFreezeDuration = 0;
  let previousEnd = 0;
  for (const eff of rawFreezes) {
    const maxOutputPos = baseDur + addedFreezeDuration;
    // A freeze placed inside the one before it starts when that one ends, so the clip never rewinds.
    const clampedStart = clamp(Math.max(eff.start, previousEnd), 0, maxOutputPos);
    const dur = Math.max(0.05, eff.duration);
    resolved.push({
      effect: eff,
      outputStart: clampedStart,
      outputEnd: clampedStart + dur,
    });
    addedFreezeDuration += dur;
    previousEnd = clampedStart + dur;
  }
  return resolved;
}

export function totalOutputDuration(state: Pick<QuickEditorState, 'segments' | 'effects'>): number {
  const baseDur = baseSegmentsDuration(state.segments);
  const freezes = getSortedFreezeEffects(state.effects, state.segments);
  let freezeTotal = 0;
  for (const f of freezes) {
    freezeTotal += f.outputEnd - f.outputStart;
  }
  return baseDur + freezeTotal;
}

export type OutputTimeMapping = {
  sourceTime: number;
  segmentIndex: number;
  segment: TimelineSegment | null;
  isFrozen: boolean;
  freezeEffect: EditorEffect | null;
  freezeProgress: number;
  baseOutputTime: number;
  /** Output seconds into the current segment. */
  localOut: number;
};

function mapBaseTimeToSegment(
  segments: TimelineSegment[],
  baseTime: number,
): { sourceTime: number; segmentIndex: number; segment: TimelineSegment | null; localOut: number } {
  if (segments.length === 0) {
    return { sourceTime: 0, segmentIndex: -1, segment: null, localOut: 0 };
  }
  let cursor = 0;
  const clampedBase = Math.max(0, baseTime);
  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    const dur = segmentOutputDuration(seg);
    // Internal ranges are half-open. A frame exactly on the cut must come
    // from the incoming segment, even if the cumulative duration rounded up.
    // Keep the last endpoint for scrubbing to the end.
    if (clampedBase < cursor + dur - 1e-9 || i === segments.length - 1) {
      const localOut = clamp(clampedBase - cursor, 0, dur);
      const sourceTime = clamp(
        seg.sourceStart + segmentSourceOffset(seg, localOut),
        seg.sourceStart,
        seg.sourceEnd,
      );
      return { sourceTime, segmentIndex: i, segment: seg, localOut };
    }
    cursor += dur;
  }
  const last = segments[segments.length - 1];
  return {
    sourceTime: last.sourceEnd,
    segmentIndex: segments.length - 1,
    segment: last,
    localOut: segmentOutputDuration(last),
  };
}

export function outputTimeToSourceTime(
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
  outputTime: number,
): OutputTimeMapping {
  const totalDur = totalOutputDuration(state);
  const t = clamp(outputTime, 0, totalDur);
  const freezes = getSortedFreezeEffects(state.effects, state.segments);

  let priorFreezeDuration = 0;
  for (const f of freezes) {
    if (t < f.outputStart) {
      break;
    }
    if (t >= f.outputStart && t < f.outputEnd) {
      const baseTimeAtFreeze = f.outputStart - priorFreezeDuration;
      const mapped = mapBaseTimeToSegment(state.segments, baseTimeAtFreeze);
      return {
        ...mapped,
        isFrozen: true,
        freezeEffect: f.effect,
        freezeProgress: clamp((t - f.outputStart) / (f.outputEnd - f.outputStart), 0, 1),
        baseOutputTime: baseTimeAtFreeze,
      };
    }
    priorFreezeDuration += f.outputEnd - f.outputStart;
  }

  const baseOutputTime = Math.max(0, t - priorFreezeDuration);
  const mapped = mapBaseTimeToSegment(state.segments, baseOutputTime);
  return {
    ...mapped,
    isFrozen: false,
    freezeEffect: null,
    freezeProgress: 0,
    baseOutputTime,
  };
}

export function splitSegmentAt(
  segments: TimelineSegment[],
  effects: EditorEffect[],
  outputTime: number,
  minPieceSeconds = 0.2,
): { segments: TimelineSegment[]; createdSegmentId: string | null } {
  const mapping = outputTimeToSourceTime({ segments, effects }, outputTime);
  if (!mapping.segment || mapping.segmentIndex < 0) {
    return { segments, createdSegmentId: null };
  }
  const seg = mapping.segment;
  const splitSource = mapping.sourceTime;
  const localOut = mapping.localOut;
  if (localOut < minPieceSeconds || segmentOutputDuration(seg) - localOut < minPieceSeconds) {
    return { segments, createdSegmentId: null };
  }

  const secondId = pieceId(seg);
  // A ramp is shaped over the whole segment, so splitting drops it on both pieces.
  const first: TimelineSegment = {
    ...seg,
    sourceEnd: splitSource,
    ramp: null,
  };
  const second: TimelineSegment = {
    id: secondId,
    sourceStart: splitSource,
    sourceEnd: seg.sourceEnd,
    speed: seg.speed,
    muted: seg.muted,
    ramp: null,
    transitionIn: null,
  };

  const nextSegments = [
    ...segments.slice(0, mapping.segmentIndex),
    first,
    second,
    ...segments.slice(mapping.segmentIndex + 1),
  ];
  return { segments: nextSegments, createdSegmentId: secondId };
}

export function deleteSegment(
  segments: TimelineSegment[],
  segmentId: string,
): TimelineSegment[] {
  if (segments.length <= 1) return segments;
  const filtered = segments.filter((seg) => seg.id !== segmentId);
  return filtered.length > 0 ? filtered : segments;
}

export function setSegmentSpeed(
  segments: TimelineSegment[],
  segmentId: string,
  speed: number,
): TimelineSegment[] {
  const clampedSpeed = clamp(speed, 0.25, 4);
  return segments.map((seg) =>
    seg.id === segmentId ? { ...seg, speed: clampedSpeed } : seg,
  );
}

export function setSegmentMuted(
  segments: TimelineSegment[],
  segmentId: string,
  muted: boolean,
): TimelineSegment[] {
  return segments.map((seg) =>
    seg.id === segmentId ? { ...seg, muted } : seg,
  );
}

export function trimSourceBounds(
  segments: TimelineSegment[],
  sourceDuration: number,
  newStart: number,
  newEnd: number,
): TimelineSegment[] {
  const start = clamp(newStart, 0, Math.max(0, sourceDuration - 0.2));
  const end = clamp(newEnd, start + 0.2, sourceDuration);
  if (segments.length === 0) {
    return [
      {
        id: nextEditorId('seg'),
        sourceStart: start,
        sourceEnd: end,
        speed: 1,
        muted: false,
      },
    ];
  }
  const clipped: TimelineSegment[] = [];
  for (const seg of segments) {
    const s = Math.max(seg.sourceStart, start);
    const e = Math.min(seg.sourceEnd, end);
    if (e - s >= 0.05) {
      clipped.push({ ...seg, sourceStart: s, sourceEnd: e });
    }
  }
  if (clipped.length === 0) {
    return [
      {
        id: segments[0].id,
        sourceStart: start,
        sourceEnd: end,
        speed: segments[0].speed,
        muted: segments[0].muted,
      },
    ];
  }
  return clipped;
}

export function applySilenceCuts(
  segments: TimelineSegment[],
  silences: SilenceRegion[],
  minKeepSeconds = 0.25,
): TimelineSegment[] {
  if (silences.length === 0) return segments;

  const sortedSilences = silences
    .filter((s) => s.end > s.start)
    .slice()
    .sort((a, b) => a.start - b.start);

  const result: TimelineSegment[] = [];
  for (const seg of segments) {
    let slices: Array<{ start: number; end: number }> = [
      { start: seg.sourceStart, end: seg.sourceEnd },
    ];
    for (const silence of sortedSilences) {
      const nextSlices: Array<{ start: number; end: number }> = [];
      for (const piece of slices) {
        if (silence.end <= piece.start || silence.start >= piece.end) {
          nextSlices.push(piece);
          continue;
        }
        if (silence.start > piece.start) {
          nextSlices.push({ start: piece.start, end: silence.start });
        }
        if (silence.end < piece.end) {
          nextSlices.push({ start: silence.end, end: piece.end });
        }
      }
      slices = nextSlices;
    }

    const untouched =
      slices.length === 1 && slices[0].start === seg.sourceStart && slices[0].end === seg.sourceEnd;
    if (untouched) {
      result.push(seg);
      continue;
    }
    let keptFirst = false;
    for (const piece of slices) {
      if (piece.end - piece.start >= minKeepSeconds) {
        result.push({
          id: keptFirst ? pieceId(seg) : seg.id,
          sourceStart: piece.start,
          sourceEnd: piece.end,
          speed: seg.speed,
          muted: seg.muted,
          ramp: null,
          transitionIn: keptFirst ? null : (seg.transitionIn ?? null),
        });
        keptFirst = true;
      }
    }
  }

  return result.length > 0 ? result : segments;
}

export type FlashSafetyResult = {
  safe: boolean;
  violationTimes: number[];
  message: string | null;
};

/** Whether an effect counts towards the one-flash-a-second limit. */
export const isFlash = (eff: Pick<EditorEffect, 'type' | 'fx'>): boolean =>
  eff.type === 'flash' || (eff.type === 'fx' && fxSpec(eff.fx)?.flashes === true);

export function validateFlashSafety(effects: EditorEffect[]): FlashSafetyResult {
  const flashes = effects
    .filter(isFlash)
    .slice()
    .sort((a, b) => a.start - b.start);

  const violationTimes: number[] = [];
  for (let i = 1; i < flashes.length; i += 1) {
    if (flashes[i].start - flashes[i - 1].start < 1.0) {
      violationTimes.push(flashes[i].start);
    }
  }

  if (violationTimes.length > 0) {
    return {
      safe: false,
      violationTimes,
      message: 'Flash safety cap: maximum 1 flash per 1.0s rolling window.',
    };
  }
  return { safe: true, violationTimes: [], message: null };
}

export function addEffectSafe(
  effects: EditorEffect[],
  candidate: Omit<EditorEffect, 'id'>,
): { effects: EditorEffect[]; error: string | null } {
  const newEffect: EditorEffect = {
    ...candidate,
    id: nextEditorId('fx'),
  };
  const next = [...effects, newEffect];
  if (isFlash(candidate)) {
    const check = validateFlashSafety(next);
    if (!check.safe) {
      return { effects, error: check.message };
    }
  }
  return { effects: next, error: null };
}

export function applyVibeBundle(
  state: QuickEditorState,
  bundleId: VibeBundleId,
  atTime: number,
): QuickEditorState {
  const t = clamp(atTime, 0, Math.max(0.2, totalOutputDuration(state) - 0.1));
  const next = cloneEditorState(state);

  if (bundleId === 'hype') {
    next.colorLook = 'vivid_gamer';
    next.captions.style = 'pop';
    next.effects.push(
      {
        id: nextEditorId('fx'),
        type: 'zoom_punch',
        start: t,
        duration: 0.45,
        intensity: 1.25,
        target: 'cam',
      },
      {
        id: nextEditorId('fx'),
        type: 'shake',
        start: t,
        duration: 0.35,
        intensity: 0.7,
        target: 'both',
      },
    );
    const withFlash = addEffectSafe(next.effects, {
      type: 'flash',
      start: t,
      duration: 0.14,
      intensity: 0.65,
      target: 'both',
    });
    next.effects = withFlash.effects;
    next.audio.sfxCues.push({
      id: nextEditorId('sfx'),
      kind: 'bass_boom',
      time: t,
      volume: 0.85,
    });
    return next;
  }

  if (bundleId === 'clutch_freeze') {
    next.colorLook = 'high_contrast';
    next.captions.style = 'karaoke_box';
    next.effects.push(
      {
        id: nextEditorId('fx'),
        type: 'freeze_frame',
        start: t,
        duration: 1.1,
        intensity: 1,
        target: 'both',
      },
      {
        id: nextEditorId('fx'),
        type: 'zoom_punch',
        start: t,
        duration: 1.1,
        intensity: 1.3,
        target: 'game',
      },
      {
        id: nextEditorId('fx'),
        type: 'callout',
        start: t,
        duration: 1.1,
        intensity: 1,
        target: 'both',
        label: 'WHAT A PLAY',
      },
    );
    next.audio.sfxCues.push({
      id: nextEditorId('sfx'),
      kind: 'riser',
      time: Math.max(0, t - 0.55),
      volume: 0.75,
    });
    return followFreezes(state, next);
  }

  // 'velocity': clean speed ramp feel on the selected or active segment + whoosh
  next.colorLook = 'clean_pop';
  const mapped = outputTimeToSourceTime(next, t);
  next.audio.sfxCues.push({
    id: nextEditorId('sfx'),
    kind: 'whoosh',
    time: t,
    volume: 0.8,
  });
  if (!mapped.segment) return next;
  const split = splitSegmentAt(next.segments, next.effects, Math.max(0.25, t), 0.2);
  const faster = split.createdSegmentId ?? mapped.segment.id;
  const retimed = retimeSegments(next, setSegmentSpeed(split.segments, faster, 1.5)).state;
  return split.createdSegmentId ? { ...retimed, selectedSegmentId: faster } : retimed;
}

export function maskProfanity(text: string): string {
  if (!text) return text;
  let masked = text;
  for (const word of PROFANITY_LIST) {
    const pattern = new RegExp(`\\b${word}\\b`, 'gi');
    masked = masked.replace(pattern, (match) => {
      if (match.length <= 2) return '*'.repeat(match.length);
      return `${match[0]}${'*'.repeat(match.length - 1)}`;
    });
  }
  return masked;
}

/** Seconds, or null for what is no time. One without end would be saved with the edit, which could then never be opened. */
function parseTimestampToSeconds(raw: string): number | null {
  const at = /^(-)?(?:(?:(\d{1,3}):)?(\d{1,3}):)?(\d{1,6}(?:[.,]\d+)?)$/.exec(raw.trim());
  if (!at) return null;
  const seconds = Number(at[2] ?? 0) * 3600 + Number(at[3] ?? 0) * 60 + Number(at[4].replace(',', '.'));
  return at[1] ? -seconds : seconds;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', lrm: '', rlm: '', '#39': "'", '#34': '"' };
/** The words alone: marks for italics, colors, places and voices are for a player and would be drawn as they stand. */
const spokenText = (text: string): string => text
  .replace(/<\/?[a-z][^<>]*>|<[\d:.]+>|\{\\[^{}]*\}/gi, '')
  .replace(/&(amp|lt|gt|quot|apos|nbsp|lrm|rlm|#39|#34);/g, (_, name: string) => ENTITIES[name])
  .replace(/\s+/g, ' ').trim();

function formatSeconds(seconds: number, decimalSep: ',' | '.'): string {
  const safe = Math.max(0, seconds);
  const totalMs = Math.round(safe * 1000);
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const sec = totalSec % 60;
  const totalMin = Math.floor(totalSec / 60);
  const min = totalMin % 60;
  const hr = Math.floor(totalMin / 60);
  const pad2 = (n: number) => String(n).padStart(2, '0');
  const pad3 = (n: number) => String(n).padStart(3, '0');
  return `${pad2(hr)}:${pad2(min)}:${pad2(sec)}${decimalSep}${pad3(ms)}`;
}

function splitCaptionWords(text: string, start: number, end: number): CaptionWord[] {
  const rawWords = text
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (rawWords.length === 0) return [];
  const dur = Math.max(0.05, end - start);
  const step = dur / rawWords.length;
  return rawWords.map((word, idx) => ({
    text: word,
    start: start + idx * step,
    end: start + (idx + 1) * step,
  }));
}

/** Spreads start..end over the words in proportion to their length, end to end. */
function spreadWordsByLength(texts: string[], start: number, end: number): CaptionWord[] {
  const total = texts.reduce((sum, t) => sum + t.length, 0);
  const span = Math.max(0, end - start);
  let used = 0;
  return texts.map((text) => {
    const from = start + (span * used) / total;
    used += text.length;
    return { text, start: from, end: start + (span * used) / total };
  });
}

/** A word as it is heard: capitals and punctuation don't make it another word. */
const heardAs = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '') || text;

/** The longest run of words both lists have in the same order, as pairs of places. */
function sameWords(before: string[], after: string[]): Array<[number, number]> {
  const longest = Array.from({ length: before.length + 1 }, () => new Array<number>(after.length + 1).fill(0));
  for (let i = before.length - 1; i >= 0; i -= 1) {
    for (let j = after.length - 1; j >= 0; j -= 1) {
      longest[i][j] = before[i] === after[j] ? longest[i + 1][j + 1] + 1 : Math.max(longest[i + 1][j], longest[i][j + 1]);
    }
  }
  const pairs: Array<[number, number]> = [];
  for (let i = 0, j = 0; i < before.length && j < after.length; ) {
    if (before[i] === after[j]) pairs.push([i++, j++]);
    else if (longest[i + 1][j] >= longest[i][j + 1]) i += 1;
    else j += 1;
  }
  return pairs;
}

/** A word added where there is less quiet than this shares the time of the word beside it. */
const MIN_ADDED_WORD_SECONDS = 0.1;

/**
 * New text for a caption line that keeps its word timings. A word that didn't change keeps its own
 * time, so cuts and bleeps still find it. Changed words take the time of the words they replaced,
 * and added ones the quiet where they were typed.
 */
export function retimeEditedLine(line: CaptionLine, text: string): CaptionLine {
  const old = line.words;
  if (!old) return { ...line, text };
  const texts = text.trim().split(/\s+/).filter(Boolean);
  // Cleared text keeps no word list, so a later cut leaves the empty line alone.
  if (texts.length === 0) return { ...line, text, words: undefined };

  const before = old.map((w) => heardAs(w.text));
  const after = texts.map(heardAs);
  let same = sameWords(before, after);
  // With the same count, each word goes by its place, unless one went out and another came in.
  if (before.length === after.length && same.length < before.filter((w, i) => w === after[i]).length + 2) same = [];

  const words: CaptionWord[] = [];
  let i = 0;
  let j = 0;
  for (const [keptOld, keptNew] of [...same, [old.length, texts.length]]) {
    const gone = old.slice(i, keptOld);
    const added = texts.slice(j, keptNew);
    const next: CaptionWord | undefined = old[keptOld];
    let kept: CaptionWord | undefined = next && { ...next, text: texts[keptNew] };
    if (gone.length === added.length) {
      words.push(...gone.map((w, n) => ({ ...w, text: added[n] })));
    } else if (gone.length > 0) {
      if (added.length > 0) words.push(...spreadWordsByLength(added, gone[0].start, gone[gone.length - 1].end));
    } else {
      let from = words.length > 0 ? words[words.length - 1].end : line.start;
      let to = next ? next.start : line.end;
      if (to - from < MIN_ADDED_WORD_SECONDS * added.length) {
        const beside = words.pop();
        if (beside) {
          from = beside.start;
          to = Math.max(to, beside.end);
          added.unshift(beside.text);
        } else if (kept) {
          to = kept.end;
          added.push(kept.text);
          kept = undefined;
        }
      }
      words.push(...spreadWordsByLength(added, from, to));
    }
    if (kept) words.push(kept);
    i = keptOld + 1;
    j = keptNew + 1;
  }
  return { ...line, text, words };
}

/**
 * Respells one timed word. Its replacement words share that word's own time by length;
 * empty text removes the word, and a line left with no words goes too.
 */
export function fixCaptionWord(
  state: QuickEditorState,
  lineId: string,
  wordIndex: number,
  text: string,
): QuickEditorState {
  const line = state.captions.lines.find((l) => l.id === lineId);
  const word = line?.words?.[wordIndex];
  if (!line?.words || !word) return state;
  const texts = text.trim().split(/\s+/).filter(Boolean);
  if (texts.length === 1 && texts[0] === word.text) return state;
  const words = [
    ...line.words.slice(0, wordIndex),
    ...(texts.length > 0 ? spreadWordsByLength(texts, word.start, word.end) : []),
    ...line.words.slice(wordIndex + 1),
  ];
  const lines =
    words.length === 0
      ? state.captions.lines.filter((l) => l.id !== lineId)
      : state.captions.lines.map((l) =>
          l.id === lineId ? { ...l, words, text: words.map((w) => w.text).join(' ') } : l,
        );
  return { ...state, captions: { ...state.captions, lines } };
}

/** The captions in an SRT, and how many were left out because they end before they start. */
export function readSrt(srtText: string): { lines: CaptionLine[]; backwards: number } {
  const normalized = srtText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!normalized) return { lines: [], backwards: 0 };
  const blocks = normalized.split(/\n{2,}/);
  const lines: CaptionLine[] = [];
  let backwards = 0;

  for (const block of blocks) {
    const rows = block
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    if (rows.length === 0) continue;

    let timeRowIndex = 0;
    if (!rows[0].includes('-->') && rows.length > 1 && rows[1].includes('-->')) {
      timeRowIndex = 1;
    }
    const timeRow = rows[timeRowIndex];
    if (!timeRow || !timeRow.includes('-->')) continue;

    const [rawStart, rawEndPart] = timeRow.split('-->');
    const rawEnd = rawEndPart.trim().split(/\s+/)[0];
    const from = parseTimestampToSeconds(rawStart);
    const to = parseTimestampToSeconds(rawEnd);
    if (from === null || to === null || to < 0) continue;
    const text = spokenText(rows.slice(timeRowIndex + 1).join(' '));
    if (!text) continue;
    if (to <= from) {
      backwards += 1;
      continue;
    }
    const start = Math.max(0, from);
    if (to <= start) continue;
    const end = Math.max(start + 0.05, to);

    lines.push({
      id: nextEditorId('cap'),
      start,
      end,
      text,
      words: splitCaptionWords(text, start, end),
    });
  }
  return { lines, backwards };
}

export const parseSrt = (srtText: string): CaptionLine[] => readSrt(srtText).lines;

export function readVtt(vttText: string): { lines: CaptionLine[]; backwards: number } {
  const normalized = vttText
    .replace(/^\uFEFF/, '')
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    .replace(/^WEBVTT[^\n]*\n?/i, '')
    .trim();
  return readSrt(normalized);
}

export const parseVtt = (vttText: string): CaptionLine[] => readVtt(vttText).lines;

export function serializeSrt(lines: CaptionLine[], shouldMaskProfanity = false): string {
  const sorted = lines.filter((l) => l.text.trim()).sort((a, b) => a.start - b.start);
  return sorted
    .map((line, index) => {
      const text = shouldMaskProfanity ? maskProfanity(line.text) : line.text;
      return `${index + 1}\n${formatSeconds(line.start, ',')} --> ${formatSeconds(line.end, ',')}\n${text}`;
    })
    .join('\n\n')
    .concat(sorted.length > 0 ? '\n' : '');
}

export function serializeVtt(lines: CaptionLine[], shouldMaskProfanity = false): string {
  const sorted = lines.filter((l) => l.text.trim()).sort((a, b) => a.start - b.start);
  const body = sorted
    .map((line) => {
      const text = shouldMaskProfanity ? maskProfanity(line.text) : line.text;
      return `${formatSeconds(line.start, '.')} --> ${formatSeconds(line.end, '.')}\n${text}`;
    })
    .join('\n\n');
  return body ? `WEBVTT\n\n${body}\n` : 'WEBVTT\n';
}

export function regroupWordsToLines(
  words: CaptionWord[],
  maxWordsPerLine = 4,
  maxPauseSeconds = 0.65,
): CaptionLine[] {
  const cleanWords = words.filter((w) => w.text.trim().length > 0);
  if (cleanWords.length === 0) return [];

  const lines: CaptionLine[] = [];
  let bucket: CaptionWord[] = [];

  const flushBucket = () => {
    if (bucket.length === 0) return;
    const start = bucket[0].start;
    const end = Math.max(start + 0.1, bucket[bucket.length - 1].end);
    lines.push({
      id: nextEditorId('cap'),
      start,
      end,
      text: bucket.map((w) => w.text.trim()).join(' '),
      words: bucket.map((w) => ({ ...w })),
    });
    bucket = [];
  };

  for (const word of cleanWords) {
    if (bucket.length > 0) {
      const prev = bucket[bucket.length - 1];
      const gap = word.start - prev.end;
      const endsSentence = /[.!?]$/.test(prev.text.trim());
      if (bucket.length >= maxWordsPerLine || gap > maxPauseSeconds || endsSentence) {
        flushBucket();
      }
    }
    bucket.push(word);
  }
  flushBucket();
  return lines;
}

/** The Windows app keeps the older name, so what people already saved there still loads. */
const PRESET_STORAGE_KEY = import.meta.env?.MODE === 'desktop' ? 'replayforge.quickEditor.channelPresets.v1' : 'tiltup.quickEditor.channelPresets.v1';

export const channelPresetsStorage = {
  load(): ChannelLayoutPreset[] {
    // Reading localStorage itself throws when the browser blocks site data.
    try {
      if (typeof localStorage === 'undefined') return [];
      const raw = localStorage.getItem(PRESET_STORAGE_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as ChannelLayoutPreset[]) : [];
    } catch {
      return [];
    }
  },
  /** False when the browser would not store them (blocked or full). */
  save(presets: ChannelLayoutPreset[]): boolean {
    try {
      if (typeof localStorage === 'undefined') return false;
      localStorage.setItem(PRESET_STORAGE_KEY, JSON.stringify(presets));
      return true;
    } catch {
      return false;
    }
  },
  /** The stored list, or null when the browser would not store it. */
  upsert(preset: ChannelLayoutPreset): ChannelLayoutPreset[] | null {
    const existing = this.load().filter((item) => item.id !== preset.id);
    const next = [preset, ...existing];
    return this.save(next) ? next : null;
  },
  /** The stored list, or null when the browser would not store it. */
  remove(presetId: string): ChannelLayoutPreset[] | null {
    const next = this.load().filter((item) => item.id !== presetId);
    return this.save(next) ? next : null;
  },
};

/**
 * This edit's layout and caption look as a preset named `name`. A name already
 * saved keeps that preset's id, so saving it again replaces it.
 */
export function channelPresetFrom(
  state: QuickEditorState,
  name: string,
  presets: readonly ChannelLayoutPreset[],
  now = Date.now(),
): ChannelLayoutPreset {
  return {
    id: presets.find((p) => p.name === name)?.id ?? `preset-${now.toString(36)}`,
    name,
    layoutMode: state.layoutMode,
    camRect: { ...state.camRect },
    gameRect: { ...state.gameRect },
    hudRect: state.hudRect ? { ...state.hudRect } : null,
    camSplitRatio: state.camSplitRatio,
    pipScale: state.pipScale,
    captionStyle: state.captions.style,
    captionFont: state.captions.font,
    highlightColor: state.captions.highlightColor,
  };
}

export function applyChannelPreset(state: QuickEditorState, preset: ChannelLayoutPreset): QuickEditorState {
  return {
    ...state,
    layoutMode: preset.layoutMode,
    camRect: { ...preset.camRect },
    gameRect: { ...preset.gameRect },
    hudRect: preset.hudRect ? { ...preset.hudRect } : null,
    camSplitRatio: preset.camSplitRatio,
    pipScale: preset.pipScale,
    captions: {
      ...state.captions,
      style: preset.captionStyle ?? state.captions.style,
      font: preset.captionFont ?? state.captions.font,
      highlightColor: preset.highlightColor ?? state.captions.highlightColor,
    },
  };
}

// ---------- Stacked layout bands (cam, optional HUD strip, game) ----------

export type LayoutBand = { y: number; h: number };

export function isStackedLayout(mode: LayoutMode): boolean {
  return mode === 'stacked_cam_top' || mode === 'stacked_game_top';
}

/**
 * Vertical bands for the stacked layouts. The HUD strip always sits next to
 * the cam, between cam and game, so the bottom of the frame stays clear for
 * captions and the platform's own buttons. Given the output width and the
 * source's width/height, the strip takes the HUD box's own shape, so a
 * full-width strip shows the whole box instead of cropping its top and bottom.
 */
export function stackedBands(
  state: Pick<QuickEditorState, 'layoutMode' | 'camSplitRatio' | 'hudRect'>,
  height: number,
  width?: number,
  sourceAspect?: number,
): { cam: LayoutBand; game: LayoutBand; hud: LayoutBand | null } {
  const camH = Math.round(height * clamp(state.camSplitRatio, 0.2, 0.6));
  const rect = state.hudRect;
  let hudH = 0;
  if (rect) {
    const boxAspect = sourceAspect && rect.h > 0 ? (rect.w / rect.h) * sourceAspect : 0;
    hudH =
      width && boxAspect > 0
        ? Math.round(clamp(width / boxAspect, height * HUD_BAND_MIN_SHARE, height * HUD_BAND_MAX_SHARE))
        : Math.round(height * HUD_BAND_SHARE);
  }
  const gameH = Math.max(0, height - camH - hudH);
  if (state.layoutMode === 'stacked_game_top') {
    return {
      game: { y: 0, h: gameH },
      hud: hudH > 0 ? { y: gameH, h: hudH } : null,
      cam: { y: gameH + hudH, h: camH },
    };
  }
  return {
    cam: { y: 0, h: camH },
    hud: hudH > 0 ? { y: camH, h: hudH } : null,
    game: { y: camH + hudH, h: gameH },
  };
}

/** The corner cam's box in output pixels: in from the right edge, under the top, 0.72 as tall as it is wide. */
export function pipCornerBox(pipScale: number, width: number, height: number): { x: number; y: number; w: number; h: number } {
  const w = Math.round(width * clamp(pipScale, 0.18, 0.5));
  const margin = Math.round(width * 0.045);
  return { x: width - w - margin, y: Math.round(height * 0.09), w, h: Math.round(w * 0.72) };
}

/**
 * Where the headline card sits: high in the frame, or lower and narrower where the camera is up
 * there, so it covers no face and stays left of the apps' buttons. Shares of the picture.
 */
export function headlineSpot(
  state: Pick<QuickEditorState, 'layoutMode' | 'camSplitRatio' | 'pipScale'>, width: number, height: number,
): { centre: number; maxWidth: number; maxLines: number } {
  // A wide picture has no room above or below a corner camera, so the headline takes the lower third.
  if (height < width) return { centre: state.layoutMode === 'pip_corner' ? 0.84 : 0.2, maxWidth: 0.86, maxLines: 2 };
  let below = 0;
  if (state.layoutMode === 'stacked_cam_top') below = state.camSplitRatio;
  if (state.layoutMode === 'pip_corner') {
    const pip = pipCornerBox(state.pipScale, width, height);
    below = (pip.y + pip.h) / height + 0.1;
  }
  return below > 0.22 ? { centre: Math.min(below, 0.42), maxWidth: 0.7, maxLines: 3 } : { centre: 0.22, maxWidth: 0.86, maxLines: 2 };
}

// ---------- Source ranges on the output timeline ----------

/**
 * A freeze placed at output time T holds the frame at base time T minus the
 * freezes before it, so a base time moves later by every freeze at or before it.
 */
export function baseToOutputTime(
  freezes: ReturnType<typeof getSortedFreezeEffects>,
  base: number,
): number {
  let added = 0;
  for (const f of freezes) {
    if (f.outputStart - added <= base) added += f.outputEnd - f.outputStart;
  }
  return base + added;
}

/**
 * Shrinks each silence by `pad` seconds at both ends, so a cut keeps a breath
 * of room around the speech. Silences left shorter than `minLength` drop out.
 * One that runs into the start or the end of a file `duration` long has no speech
 * on that side, so nothing is kept there: it would play as a flash of dead air.
 */
export function padSilences(regions: SilenceRegion[], pad: number, minLength = 0.15, duration = Infinity): SilenceRegion[] {
  return regions
    .map((r) => {
      const first = r.start <= 0.05;
      const last = r.end >= duration - 0.15;
      if (first === last) return { start: r.start + pad, end: r.end - pad };
      return first ? { start: 0, end: r.end - pad } : { start: r.start + pad, end: Math.max(r.end, duration) };
    })
    .filter((r) => r.end - r.start >= minLength);
}

/** Output start and end of every segment, freeze frames included. */
export function segmentOutputSpans(
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
): SilenceRegion[] {
  const freezes = getSortedFreezeEffects(state.effects, state.segments);
  const spans: SilenceRegion[] = [];
  let cursor = 0;
  state.segments.forEach((seg, i) => {
    const dur = segmentOutputDuration(seg);
    const start = i === 0 ? 0 : spans[i - 1].end;
    spans.push({ start, end: baseToOutputTime(freezes, cursor + dur) });
    cursor += dur;
  });
  return spans;
}

/**
 * Every output time where source time `t` plays (a hook copy can play it twice).
 * Beats are found in source time and drawn on the output timeline through this.
 */
export function sourceTimeToOutputTimes(
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
  t: number,
): number[] {
  const freezes = getSortedFreezeEffects(state.effects, state.segments);
  const times: number[] = [];
  let cursor = 0;
  for (const seg of state.segments) {
    if (t >= seg.sourceStart && t < seg.sourceEnd) {
      times.push(baseToOutputTime(freezes, cursor + segmentOutputOffset(seg, t - seg.sourceStart)));
    }
    cursor += segmentOutputDuration(seg);
  }
  return times;
}

/**
 * Where a source-time range lands on the output timeline: one piece per kept
 * segment that plays part of it, in output seconds (freeze frames included).
 */
export function sourceRangeToOutputRanges(
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
  start: number,
  end: number,
): SilenceRegion[] {
  const freezes = getSortedFreezeEffects(state.effects, state.segments);
  const toOutput = (base: number): number => baseToOutputTime(freezes, base);
  const pieces: SilenceRegion[] = [];
  let cursor = 0;
  for (const seg of state.segments) {
    const dur = segmentOutputDuration(seg);
    const lo = Math.max(start, seg.sourceStart);
    const hi = Math.min(end, seg.sourceEnd);
    if (hi - lo > 1e-6) {
      pieces.push({
        start: toOutput(cursor + segmentOutputOffset(seg, lo - seg.sourceStart)),
        end: toOutput(cursor + segmentOutputOffset(seg, hi - seg.sourceStart)),
      });
    }
    cursor += dur;
  }
  return pieces;
}

// ---------- Timeline editing: move, edge trim, snap, cut by words ----------

export function updateSegment(
  segments: TimelineSegment[],
  segmentId: string,
  patch: Partial<Omit<TimelineSegment, 'id'>>,
): TimelineSegment[] {
  return segments.map((seg) => (seg.id === segmentId ? { ...seg, ...patch } : seg));
}

/** Moves a segment to a new place in the edit. A hook teaser stays first. */
export function moveSegment(
  segments: TimelineSegment[],
  segmentId: string,
  toIndex: number,
): TimelineSegment[] {
  const from = segments.findIndex((seg) => seg.id === segmentId);
  if (from < 0 || isHookSegment(segments[from])) return segments;
  const rest = segments.filter((seg) => seg.id !== segmentId);
  // A split hook has several pieces, all first.
  const firstMovable = rest.filter(isHookSegment).length;
  const at = clamp(Math.round(toIndex), firstMovable, rest.length);
  if (at === from) return segments;
  return [...rest.slice(0, at), segments[from], ...rest.slice(at)];
}

/** Source seconds per output second for a segment (a ramp counts as its average). */
function segmentSourcePerOutput(seg: TimelineSegment): number {
  const out = segmentOutputDuration(seg);
  if (!seg.ramp || out <= 0) return clamp(seg.speed, 0.25, 4);
  return Math.max(0, seg.sourceEnd - seg.sourceStart) / out;
}

/**
 * Drags one edge of a segment by `outputDelta` output seconds. The segment keeps
 * at least `minOutputSeconds` and never runs past the source.
 */
export function trimSegmentEdge(
  segments: TimelineSegment[],
  segmentId: string,
  edge: 'start' | 'end',
  outputDelta: number,
  sourceDuration: number,
  minOutputSeconds = 0.2,
): TimelineSegment[] {
  return segments.map((seg) => {
    if (seg.id !== segmentId) return seg;
    const rate = segmentSourcePerOutput(seg);
    const minSpan = minOutputSeconds * rate;
    const delta = outputDelta * rate;
    if (edge === 'start') {
      const sourceStart = clamp(seg.sourceStart + delta, 0, Math.max(0, seg.sourceEnd - minSpan));
      return { ...seg, sourceStart };
    }
    const sourceEnd = clamp(seg.sourceEnd + delta, seg.sourceStart + minSpan, sourceDuration);
    return { ...seg, sourceEnd };
  });
}

export type TimelineItemRef =
  | { kind: 'caption'; id: string }
  | { kind: 'effect'; id: string }
  | { kind: 'sticker'; id: string }
  | { kind: 'sfx'; id: string };

/** Output start of a caption line, effect, sticker or sound cue, or null if gone. */
export function timelineItemStart(state: QuickEditorState, ref: TimelineItemRef): number | null {
  if (ref.kind === 'caption') return state.captions.lines.find((l) => l.id === ref.id)?.start ?? null;
  if (ref.kind === 'effect') return state.effects.find((e) => e.id === ref.id)?.start ?? null;
  if (ref.kind === 'sticker') return state.stickers.find((s) => s.id === ref.id)?.start ?? null;
  return state.audio.sfxCues.find((c) => c.id === ref.id)?.time ?? null;
}

/** Moves one timeline item by `delta` output seconds, never before 0. */
export function shiftTimelineItem(
  state: QuickEditorState,
  ref: TimelineItemRef,
  delta: number,
): QuickEditorState {
  const start = timelineItemStart(state, ref);
  if (start === null) return state;
  const d = Math.max(-start, delta);
  if (ref.kind === 'caption') {
    return {
      ...state,
      captions: {
        ...state.captions,
        lines: state.captions.lines.map((l) =>
          l.id !== ref.id
            ? l
            : {
                ...l,
                start: l.start + d,
                end: l.end + d,
                words: l.words?.map((w) => ({ ...w, start: w.start + d, end: w.end + d })),
              },
        ),
      },
    };
  }
  if (ref.kind === 'effect') {
    const effects = state.effects.map((e) => (e.id === ref.id ? { ...e, start: e.start + d } : e));
    const moved = effects.find((e) => e.id === ref.id);
    // The flash cap holds while dragging: a flash stops short of landing within a second of another.
    if (moved && isFlash(moved) && !validateFlashSafety(effects).safe) return state;
    return { ...state, effects };
  }
  if (ref.kind === 'sticker') {
    return {
      ...state,
      stickers: state.stickers.map((s) => (s.id === ref.id ? { ...s, start: s.start + d, end: s.end + d } : s)),
    };
  }
  return {
    ...state,
    audio: {
      ...state.audio,
      sfxCues: state.audio.sfxCues.map((c) => (c.id === ref.id ? { ...c, time: c.time + d } : c)),
    },
  };
}

/** Where an item shows: a freeze where playback puts it, anything else at its own start. */
export function shownItemStart(state: QuickEditorState, ref: TimelineItemRef): number | null {
  return (ref.kind === 'effect'
    ? getSortedFreezeEffects(state.effects, state.segments).find((f) => f.effect.id === ref.id)?.outputStart
    : undefined) ?? timelineItemStart(state, ref);
}

/** Moves one timeline item so that it shows at `to`, so a freeze lands where it was sent. */
export function moveItemTo(state: QuickEditorState, ref: TimelineItemRef, to: number): QuickEditorState {
  const shown = shownItemStart(state, ref);
  const start = timelineItemStart(state, ref);
  if (shown === null || start === null || Math.abs(to - shown) < 0.0005) return state;
  return followFreezes(state, shiftTimelineItem(state, ref, to - start));
}

/** Pulls `t` onto the nearest target within `threshold` seconds. */
export function snapTime(
  t: number,
  targets: ArrayLike<number>,
  threshold: number,
): { time: number; target: number | null } {
  let best: number | null = null;
  let bestGap = threshold;
  for (let i = 0; i < targets.length; i += 1) {
    const gap = Math.abs(targets[i] - t);
    if (gap <= bestGap) {
      bestGap = gap;
      best = targets[i];
    }
  }
  return best === null ? { time: t, target: null } : { time: best, target: best };
}

/** Drops the later of two flashes brought within a second of each other, so the flash cap holds. */
export function keepFlashCap(effects: EditorEffect[]): EditorEffect[] {
  let kept = effects;
  for (let check = validateFlashSafety(kept); !check.safe; check = validateFlashSafety(kept)) {
    const drop = kept.findIndex((eff) => isFlash(eff) && eff.start === check.violationTimes[0]);
    kept = kept.filter((_, i) => i !== drop);
  }
  return kept;
}

/**
 * Puts new segments in place of the edit's own (another speed, a ramp, a split, a new order, a
 * moved edge) and keeps every caption, effect, sticker and sound on the footage it was placed on.
 * What sat on footage that is no longer in the clip goes. A freeze holds the same frame for the
 * same time. `at` says where an old output time plays now. The next segments keep the ids of the
 * ones they came from; a piece split off has a new id.
 */
export function retimeSegments(
  state: QuickEditorState, segments: TimelineSegment[],
): { state: QuickEditorState; at: (t: number) => number } {
  const starts = (list: TimelineSegment[]) => {
    let cursor = 0;
    return list.map((seg) => (cursor += segmentOutputDuration(seg)) - segmentOutputDuration(seg));
  };
  const oldStarts = starts(state.segments);
  const newStarts = starts(segments);
  const oldIds = new Set(state.segments.map((seg) => seg.id));
  const freezes = getSortedFreezeEffects(state.effects, state.segments);
  const oldTotal = totalOutputDuration(state);

  type Place = { index: number; base: number; gone: boolean };
  /** Where a base time plays now. An end belongs to the moment just before it. */
  const place = (base: number, isEnd: boolean): Place => {
    let i = state.segments.length - 1;
    while (i > 0 && (isEnd ? base <= oldStarts[i] + 1e-6 : base < oldStarts[i] - 1e-9)) i -= 1;
    const seg = state.segments[i];
    if (!seg || segments.length === 0) return { index: 0, base, gone: false };
    const source = seg.sourceStart + segmentSourceOffset(seg, base - oldStarts[i]);
    const pieces = segments.flatMap((next, index) => (next.id === seg.id || !oldIds.has(next.id) ? [{ next, index }] : []));
    const holds = (next: TimelineSegment) => isEnd
      ? source > next.sourceStart + 1e-6 && source <= next.sourceEnd + 1e-6
      : source >= next.sourceStart - 1e-6 && source < next.sourceEnd - 1e-6;
    const found = pieces.find(({ next }) => next.id === seg.id && holds(next)) ?? pieces.find(({ next }) => holds(next));
    if (found) {
      return { index: found.index, base: newStarts[found.index] + segmentOutputOffset(found.next, source - found.next.sourceStart), gone: false };
    }
    // Its footage was trimmed away: the nearest edge of what is left of its segment.
    const own = pieces.find(({ next }) => next.id === seg.id) ?? pieces[0];
    if (!own) return { index: 0, base: 0, gone: true };
    const offset = segmentOutputOffset(own.next, source - own.next.sourceStart);
    // The very end of a segment is still in it.
    const gone = source < own.next.sourceStart - 1e-6 || source > own.next.sourceEnd + 1e-6;
    return { index: own.index, base: newStarts[own.index] + offset, gone };
  };

  // Freezes first: they hold a frame, and everything after them plays that much later.
  let held = 0;
  const holds = freezes
    .map((f) => {
      const to = place(f.outputStart - held, false);
      const length = f.outputEnd - f.outputStart;
      held += length;
      return { f, to, length, start: 0 };
    })
    .filter((hold) => !hold.to.gone)
    .sort((a, b) => a.to.base - b.to.base);
  let added = 0;
  for (const hold of holds) {
    hold.start = hold.to.base + added;
    added += hold.length;
  }
  const newBase = segments.reduce((sum, seg) => sum + segmentOutputDuration(seg), 0);

  type Moved = { t: number; index: number; gone: boolean };
  const move = (t: number, isEnd: boolean): Moved => {
    if (t > oldTotal) return { t: newBase + added + (t - oldTotal), index: segments.length - 1, gone: false };
    let before = 0;
    for (const f of freezes) {
      if (isEnd ? t <= f.outputStart + 1e-9 : t < f.outputStart - 1e-9) break;
      if (isEnd ? t <= f.outputEnd + 1e-9 : t < f.outputEnd - 1e-9) {
        const hold = holds.find((h) => h.f === f);
        if (hold) return { t: hold.start + (t - f.outputStart), index: hold.to.index, gone: false };
        const to = place(f.outputStart - before, isEnd);
        return { t: to.base, index: to.index, gone: true };
      }
      before += f.outputEnd - f.outputStart;
    }
    const to = place(Math.max(0, t - before), isEnd);
    let after = 0;
    for (const hold of holds) if (isEnd ? hold.to.base < to.base - 1e-6 : hold.to.base <= to.base + 1e-6) after += hold.length;
    return { t: to.base + after, index: to.index, gone: to.gone };
  };
  const at = (t: number) => move(t, false).t;

  /** Both ends of an item, or null when none of it is left. Clips that part keep it on the first. */
  const spans = segmentOutputSpans({ segments, effects: holds.map((h) => ({ ...h.f.effect, start: h.start, duration: h.length })) });
  const range = (start: number, end: number): { start: number; end: number } | null => {
    const from = move(start, false);
    if (end <= start) return from.gone ? null : { start: from.t, end: from.t };
    const to = move(end, true);
    const oldBetween = state.segments.findIndex((seg) => seg.id === segments[to.index]?.id) -
      state.segments.findIndex((seg) => seg.id === segments[from.index]?.id);
    const parted = to.index < from.index || (oldBetween >= 0 && segments.slice(from.index, to.index + 1)
      .filter((seg) => oldIds.has(seg.id)).length - 1 !== oldBetween && oldIds.has(segments[from.index].id) && oldIds.has(segments[to.index].id));
    const last = parted ? spans[from.index].end : to.t;
    return last - from.t >= 0.02 ? { start: from.t, end: last } : null;
  };

  const effects = keepFlashCap(state.effects.flatMap((eff): EditorEffect[] => {
    const frozen = freezes.find((f) => f.effect.id === eff.id);
    if (frozen) {
      const hold = holds.find((h) => h.f === frozen);
      return hold ? [{ ...eff, start: hold.start }] : [];
    }
    if (move(eff.start, false).gone) return [];
    const next = range(eff.start, eff.start + eff.duration);
    return next ? [{ ...eff, start: next.start, duration: Math.max(0.05, next.end - next.start) }] : [];
  }));
  const lines = state.captions.lines.flatMap((line): CaptionLine[] => {
    if (!line.words?.length) {
      const next = range(line.start, line.end);
      return next && next.end - next.start >= 0.05 ? [{ ...line, ...next }] : [];
    }
    const words = line.words.flatMap((word) => {
      const next = move(word.start, false).gone ? null : range(word.start, word.end);
      return next ? [{ ...word, ...next }] : [];
    });
    if (words.length === 0) return [];
    // A word that now plays before the one it followed starts a line of its own.
    const runs: (typeof words)[] = [];
    words.forEach((word, i) => {
      const gap = i ? word.start - words[i - 1].end : 0;
      if (i && gap > -0.02 && gap < line.end - line.start + 1) runs[runs.length - 1].push(word);
      else runs.push([word]);
    });
    if (runs.length === 1) {
      const whole = range(line.start, line.end);
      const first = words[0].start;
      const last = words[words.length - 1].end;
      return [{ ...line, words, text: words.length === line.words.length ? line.text : words.map((w) => w.text).join(' '),
        start: whole && whole.start <= first ? whole.start : first, end: Math.max(whole?.end ?? last, last) }];
    }
    return runs.map((run, i) => ({ ...line, id: i ? nextEditorId('cap') : line.id, words: run,
      text: run.map((w) => w.text).join(' '), start: run[0].start, end: run[run.length - 1].end }));
  });
  const keepSelected = segments.some((seg) => seg.id === state.selectedSegmentId);
  return {
    at,
    state: {
      ...state,
      segments,
      selectedSegmentId: keepSelected ? state.selectedSegmentId : segments[0]?.id ?? null,
      effects,
      captions: { ...state.captions, lines: lines.sort((a, b) => a.start - b.start) },
      stickers: state.stickers.flatMap((stk) => {
        const next = range(stk.start, stk.end);
        return next ? [{ ...stk, ...next }] : [];
      }),
      audio: { ...state.audio, sfxCues: state.audio.sfxCues.flatMap((cue) => {
        const next = move(cue.time, false);
        return next.gone ? [] : [{ ...cue, time: next.t }];
      }) },
      chatBurstAt: state.chatBurstAt === null ? null : at(state.chatBurstAt),
    },
  };
}

/**
 * A freeze adds time to the clip. After one is added, moved, resized or taken out, moves whatever
 * was already in `prev` so it stays on its footage: what follows the freeze plays that much later
 * or earlier, what sat in the hold goes with it, and a caption or sticker across it spans it.
 * What `next` adds is left where it was put.
 */
export function followFreezes(prev: QuickEditorState, next: QuickEditorState): QuickEditorState {
  const old = getSortedFreezeEffects(prev.effects, prev.segments);
  const isFreeze = (eff: EditorEffect) => eff.type === 'freeze_frame' && eff.duration > 0.01;
  const nextFreezes = next.effects.filter(isFreeze);
  const untouched = (f: EditorEffect) => nextFreezes.some((n) => n.id === f.id && n.start === f.start && n.duration === f.duration);
  if (old.length === nextFreezes.length && old.every((f) => untouched(f.effect))) return next;

  type Hold = { id: string; base: number; length: number };
  let before = 0;
  const oldHolds = old.map((f) => {
    const hold = { id: f.effect.id, base: f.outputStart - before, length: f.outputEnd - f.outputStart };
    before += hold.length;
    return hold;
  });
  // A freeze that was changed or added sits at the time it was given; the others keep their frame.
  const holds: Hold[] = oldHolds.filter((_, i) => untouched(old[i].effect));
  const baseEnd = baseSegmentsDuration(next.segments);
  for (const f of nextFreezes.filter((n) => !holds.some((h) => h.id === n.id)).sort((a, b) => a.start - b.start)) {
    let i = 0;
    let added = 0;
    while (i < holds.length && holds[i].base + added < f.start - 1e-6) added += holds[i++].length;
    holds.splice(i, 0, {
      id: f.id, base: clamp(f.start - added, i ? holds[i - 1].base : 0, baseEnd), length: Math.max(0.05, f.duration),
    });
  }
  const startOf = new Map<string, number>();
  let added = 0;
  for (const hold of holds) {
    startOf.set(hold.id, hold.base + added);
    added += hold.length;
  }

  const move = (t: number, isEnd = false): number => {
    const passed = new Set<string>();
    let base = t;
    for (let i = 0; i < old.length; i += 1) {
      const { outputStart, outputEnd } = old[i];
      if (isEnd ? t <= outputStart + 1e-9 : t < outputStart - 1e-9) break;
      if (isEnd ? t <= outputEnd + 1e-9 : t < outputEnd - 1e-9) {
        const hold = holds.find((h) => h.id === oldHolds[i].id);
        if (hold) return startOf.get(hold.id)! + Math.min(t - outputStart, hold.length);
        base = oldHolds[i].base;
        break;
      }
      passed.add(oldHolds[i].id);
      base -= oldHolds[i].length;
    }
    let after = 0;
    for (const hold of holds) {
      // Something placed right on a new freeze's frame stays there, at the start of the hold.
      if (hold.base < base - 1e-6 || (hold.base <= base + 1e-6 && passed.has(hold.id))) after += hold.length;
    }
    return base + after;
  };
  const was = {
    effects: new Set(prev.effects.map((e) => e.id)), lines: new Set(prev.captions.lines.map((l) => l.id)),
    stickers: new Set(prev.stickers.map((s) => s.id)), cues: new Set(prev.audio.sfxCues.map((c) => c.id)),
  };
  return {
    ...next,
    effects: keepFlashCap(next.effects.map((eff) => {
      const start = isFreeze(eff) ? startOf.get(eff.id) : was.effects.has(eff.id) ? move(eff.start) : undefined;
      return start === undefined ? eff : { ...eff, start };
    })),
    captions: { ...next.captions, lines: next.captions.lines.map((line) => (was.lines.has(line.id) ? {
      ...line, start: move(line.start), end: move(line.end, true),
      words: line.words?.map((word) => ({ ...word, start: move(word.start), end: move(word.end, true) })),
    } : line)) },
    stickers: next.stickers.map((s) => (was.stickers.has(s.id) ? { ...s, start: move(s.start), end: move(s.end, true) } : s)),
    audio: { ...next.audio, sfxCues: next.audio.sfxCues.map((c) => (was.cues.has(c.id) ? { ...c, time: move(c.time) } : c)) },
    chatBurstAt: next.chatBurstAt === null ? null : move(next.chatBurstAt),
  };
}

/**
 * Cuts output range [start, end) out of the edit: the video under it, the part
 * of any freeze frame it covers, and every caption word, effect, sound cue and
 * sticker inside it. Later items move up so they stay on their moments.
 * Returns the cut edit and where each old output time now plays.
 */
function cutWithRemap(
  state: QuickEditorState,
  start: number,
  end: number,
): { state: QuickEditorState; remap: (t: number) => number } {
  const total = totalOutputDuration(state);
  const lo = clamp(Math.min(start, end), 0, total);
  const hi = clamp(Math.max(start, end), 0, total);
  if (hi - lo < 0.02) return { state, remap: (t) => t };
  const baseLo = outputTimeToSourceTime(state, lo).baseOutputTime;
  const baseHi = outputTimeToSourceTime(state, hi).baseOutputTime;

  const nextSegments: TimelineSegment[] = [];
  // Pieces cut from a ramp, by their old base-time span, so what sits on them can follow.
  const flatPieces: Array<{ seg: TimelineSegment; segStart: number; from: number; to: number; piece: TimelineSegment }> = [];
  // A piece too short to keep goes too, so the cut widens over it.
  let cutLo = lo;
  let cutHi = hi;
  let cursor = 0;
  for (const seg of state.segments) {
    const dur = segmentOutputDuration(seg);
    const cutFrom = Math.max(baseLo, cursor);
    const cutTo = Math.min(baseHi, cursor + dur);
    if (cutTo - cutFrom <= 1e-6) {
      nextSegments.push(seg);
    } else {
      const leftOut = cutFrom - cursor;
      const rightOut = cursor + dur - cutTo;
      // A ramp is shaped over the whole segment, so a piece plays flat at its own
      // average rate instead: it keeps its length, and later items keep their moments.
      const piece = (sourceStart: number, sourceEnd: number, out: number, from: number): TimelineSegment => {
        const next = {
          ...seg,
          sourceStart,
          sourceEnd,
          speed: seg.ramp ? clamp(Math.round(((sourceEnd - sourceStart) / out) * 1000) / 1000, 0.25, 4) : seg.speed,
          ramp: null,
        };
        if (seg.ramp) flatPieces.push({ seg, segStart: cursor, from, to: from + out, piece: next });
        return next;
      };
      if (leftOut >= 0.05) {
        nextSegments.push(
          piece(seg.sourceStart, seg.sourceStart + segmentSourceOffset(seg, leftOut), leftOut, cursor),
        );
      } else {
        cutLo -= leftOut;
      }
      if (rightOut >= 0.05) {
        nextSegments.push({
          ...piece(seg.sourceStart + segmentSourceOffset(seg, cutTo - cursor), seg.sourceEnd, rightOut, cutTo),
          id: leftOut >= 0.05 ? pieceId(seg) : seg.id,
          transitionIn: leftOut >= 0.05 ? null : (seg.transitionIn ?? null),
        });
      } else {
        cutHi += rightOut;
      }
    }
    cursor += dur;
  }
  if (nextSegments.length === 0) return { state, remap: (t) => t };

  const removed = cutHi - cutLo;
  const inside = (t: number) => t >= cutLo && t < cutHi;
  // On a piece that now plays flat, an item moves by how far its source moment moved.
  const flatShift = (t: number): number => {
    if (flatPieces.length === 0) return 0;
    const base = outputTimeToSourceTime(state, t).baseOutputTime;
    const p = flatPieces.find((x) => base >= x.from && base < x.to);
    if (!p) return 0;
    const source = p.seg.sourceStart + segmentSourceOffset(p.seg, base - p.segStart) - p.piece.sourceStart;
    return segmentOutputOffset(p.piece, source) - (base - p.from);
  };
  const remap = (t: number) =>
    t < cutLo ? t + flatShift(t) : t >= cutHi ? t - removed + flatShift(t) : cutLo;
  // A freeze keeps whatever hold the cut leaves it.
  const holds = new Map(
    getSortedFreezeEffects(state.effects, state.segments).map((f) => [
      f.effect.id,
      {
        start: f.outputStart,
        duration: f.effect.duration - Math.max(0, Math.min(hi, f.outputEnd) - Math.max(lo, f.outputStart)),
      },
    ]),
  );
  // Closing the gap can bring two flashes within a second.
  const effects = keepFlashCap(state.effects.flatMap((eff): EditorEffect[] => {
    const hold = holds.get(eff.id);
    if (hold) return hold.duration >= 0.05 ? [{ ...eff, start: remap(hold.start), duration: hold.duration }] : [];
    if (inside(eff.start)) return [];
    // Its end follows its source moment too: across the cut, onto a flat piece, or to the cut.
    const start = remap(eff.start);
    return [{ ...eff, start, duration: Math.max(0.05, remap(eff.start + eff.duration) - start) }];
  }));
  const lines: CaptionLine[] = [];
  for (const line of state.captions.lines) {
    const words = line.words
      ?.filter((w) => !(w.start >= cutLo - 1e-3 && w.end <= cutHi + 1e-3))
      .map((w) => ({ ...w, start: remap(w.start), end: remap(w.end) }));
    if (line.words && words && words.length === 0) continue;
    const next: CaptionLine = {
      ...line,
      start: remap(line.start),
      end: remap(line.end),
      words,
      text: line.words && words ? words.map((w) => w.text).join(' ') : line.text,
    };
    if (next.end - next.start >= 0.05) lines.push(next);
  }
  const keepSelected = nextSegments.some((seg) => seg.id === state.selectedSegmentId);
  const cut: QuickEditorState = {
    ...state,
    segments: nextSegments,
    selectedSegmentId: keepSelected ? state.selectedSegmentId : nextSegments[0].id,
    effects,
    captions: { ...state.captions, lines },
    audio: {
      ...state.audio,
      sfxCues: state.audio.sfxCues
        .filter((cue) => !inside(cue.time))
        .map((cue) => ({ ...cue, time: remap(cue.time) })),
    },
    stickers: state.stickers
      .map((stk) => ({ ...stk, start: remap(stk.start), end: remap(stk.end) }))
      .filter((stk) => stk.end - stk.start >= 0.05),
  };
  return { state: cut, remap };
}

export function cutOutputRange(state: QuickEditorState, start: number, end: number): QuickEditorState {
  return cutWithRemap(state, start, end).state;
}

/**
 * Cuts several output ranges of one edit, each by the footage it names in that edit.
 * A cut on a ramp makes the piece before it play flat, which moves earlier moments,
 * so each range still to cut follows its moments through the cuts before it.
 */
export function cutOutputRanges(
  state: QuickEditorState,
  ranges: ReadonlyArray<{ start: number; end: number }>,
): QuickEditorState {
  let pending = [...ranges].sort((a, b) => b.start - a.start);
  let next = state;
  while (pending.length > 0) {
    const [range, ...rest] = pending;
    const cut = cutWithRemap(next, range.start, range.end);
    next = cut.state;
    pending = rest.map((r) => ({ start: cut.remap(r.start), end: cut.remap(r.end) }));
  }
  return next;
}

// ---------- Hook teaser: the loudest second, played first ----------

export const HOOK_SECONDS = 1;
const HOOK_ID_PREFIX = 'hook';

export function isHookSegment(seg: TimelineSegment): boolean {
  return seg.id.startsWith(`${HOOK_ID_PREFIX}-`);
}

/** An id for a new piece of `seg`: a piece of the hook stays part of the hook. */
function pieceId(seg: TimelineSegment): string {
  return nextEditorId(isHookSegment(seg) ? HOOK_ID_PREFIX : 'seg');
}

/**
 * Source start of the loudest window (by mean energy) inside the given source
 * ranges, or null when the ranges hold no sound at all. "Loudest" is all this
 * claims; it never says "best".
 */
export function findLoudestWindow(
  samples: ArrayLike<number>,
  sampleRate: number,
  ranges: SilenceRegion[],
  windowSeconds = HOOK_SECONDS,
): number | null {
  if (sampleRate <= 0 || samples.length === 0) return null;
  const hop = 0.05;
  const hopSamples = Math.max(1, Math.round(sampleRate * hop));
  const blocks = Math.ceil(samples.length / hopSamples);
  const prefix = new Float64Array(blocks + 1);
  for (let b = 0; b < blocks; b += 1) {
    let sum = 0;
    const from = b * hopSamples;
    const to = Math.min(samples.length, from + hopSamples);
    for (let i = from; i < to; i += 1) sum += samples[i] * samples[i];
    prefix[b + 1] = prefix[b] + sum;
  }
  let best: number | null = null;
  let bestMean = 0;
  for (const range of ranges) {
    const first = Math.max(0, Math.ceil(range.start / hop - 1e-9));
    const last = Math.min(blocks, Math.floor(range.end / hop + 1e-9));
    if (last <= first) continue;
    const width = Math.min(last - first, Math.max(1, Math.round(windowSeconds / hop)));
    for (let b = first; b + width <= last; b += 1) {
      const mean = (prefix[b + width] - prefix[b]) / width;
      if (mean > bestMean) {
        bestMean = mean;
        best = b * hop;
      }
    }
  }
  return best;
}

/** Source ranges the edit keeps, without any hook copy. */
export function keptSourceRanges(segments: TimelineSegment[]): SilenceRegion[] {
  return segments
    .filter((seg) => !isHookSegment(seg))
    .map((seg) => ({ start: seg.sourceStart, end: seg.sourceEnd }));
}

/** Source footage that plays nowhere in the edit, in order. A hook copy doesn't count as playing it. */
export function cutParts(state: Pick<QuickEditorState, 'segments' | 'sourceDuration'>): SilenceRegion[] {
  const gaps: SilenceRegion[] = [];
  let at = 0;
  for (const kept of keptSourceRanges(state.segments).sort((a, b) => a.start - b.start)) {
    if (kept.start - at >= 0.05) gaps.push({ start: at, end: kept.start });
    at = Math.max(at, kept.end);
  }
  if (state.sourceDuration - at >= 0.05) gaps.push({ start: at, end: state.sourceDuration });
  return gaps;
}

/**
 * Plays one cut part again, beside the footage it was cut from. Clips the cut had split become one
 * clip again when they still match. What sat in the part when it was cut doesn't come back.
 */
export function putBack(state: QuickEditorState, part: SilenceRegion): QuickEditorState {
  const { segments } = state;
  const touches = (a: number, b: number) => Math.abs(a - b) < 0.05;
  const li = segments.findIndex((seg) => !isHookSegment(seg) && touches(seg.sourceEnd, part.start));
  const ri = segments.findIndex((seg) => !isHookSegment(seg) && touches(seg.sourceStart, part.end));
  const left = segments[li];
  const right = segments[ri];
  if ((!left && !right) || part.end - part.start < 0.02) return state;
  let next: TimelineSegment[];
  let grown: TimelineSegment;
  if (left && right && ri === li + 1 && !left.ramp && !right.ramp && left.speed === right.speed && left.muted === right.muted && !right.transitionIn) {
    // A new id, so what sat on either clip finds its footage in the joined one.
    grown = { ...left, id: pieceId(left), sourceEnd: right.sourceEnd };
    next = [...segments.slice(0, li), grown, ...segments.slice(ri + 1)];
  } else if (left && !left.ramp) {
    grown = { ...left, sourceEnd: part.end };
    next = segments.map((seg) => (seg === left ? grown : seg));
  } else if (right && !right.ramp) {
    grown = { ...right, sourceStart: part.start };
    next = segments.map((seg) => (seg === right ? grown : seg));
  } else {
    // A ramp is shaped over its whole clip, so the part comes back as a clip of its own.
    const near = left ?? right;
    grown = { id: pieceId(near), sourceStart: part.start, sourceEnd: part.end, speed: 1, muted: near.muted, ramp: null, transitionIn: null };
    const at = left ? li + 1 : ri;
    next = [...segments.slice(0, at), grown, ...segments.slice(at)];
  }
  const back = retimeSegments(state, next).state;
  const lost = !next.some((seg) => seg.id === state.selectedSegmentId);
  return lost ? { ...back, selectedSegmentId: grown.id } : back;
}

/** Plays everything that was cut again. */
export function putAllBack(state: QuickEditorState): QuickEditorState {
  return cutParts(state).reduce(putBack, state);
}

/**
 * How far each end of a clip can go, in source seconds. It keeps at least 0.2 seconds of play, and
 * stops where the footage of another clip starts, so nothing plays twice by accident.
 */
export function clipLimits(state: QuickEditorState, segmentId: string): Record<'start' | 'end', { min: number; max: number }> | null {
  const seg = state.segments.find((s) => s.id === segmentId);
  if (!seg) return null;
  const least = 0.2 * segmentSourcePerOutput(seg);
  const others = keptSourceRanges(state.segments.filter((s) => s !== seg));
  const before = others.filter((o) => o.end <= seg.sourceStart + 0.001).map((o) => o.end);
  const after = others.filter((o) => o.start >= seg.sourceEnd - 0.001).map((o) => o.start);
  return {
    // A clip already shorter than the least it can be stays where it is.
    start: { min: Math.min(seg.sourceStart, Math.max(0, ...before)), max: Math.max(seg.sourceStart, seg.sourceEnd - least) },
    end: { min: Math.min(seg.sourceEnd, seg.sourceStart + least), max: Math.max(seg.sourceEnd, Math.min(state.sourceDuration, ...after)) },
  };
}

/** Moves one end of a clip to a time in the source, as far as `clipLimits` lets it. */
export function setClipEdge(state: QuickEditorState, segmentId: string, edge: 'start' | 'end', source: number): QuickEditorState {
  const limits = clipLimits(state, segmentId);
  if (!limits || !Number.isFinite(source)) return state;
  const to = clamp(source, limits[edge].min, limits[edge].max);
  const patch = edge === 'start' ? { sourceStart: to } : { sourceEnd: to };
  return retimeSegments(state, updateSegment(state.segments, segmentId, patch)).state;
}

/** The caption on show at `t`. Where two overlap it is the one that started last, so a new line is never hidden by an older one. */
export function shownCaption(lines: readonly CaptionLine[], t: number): CaptionLine | undefined {
  let shown: CaptionLine | undefined;
  for (const line of lines) if (t >= line.start && t <= line.end && line.text.trim() && (!shown || line.start >= shown.start)) shown = line;
  return shown;
}

/** How long a typed caption stays up: long enough to read, never past the end. */
export function typedCaption(state: QuickEditorState, at: number, text: string): { state: QuickEditorState; id: string } {
  const total = totalOutputDuration(state);
  const length = Math.min(total, clamp(text.length / 14, 1.8, 6));
  // Near the end there may be no time to read it, so it starts earlier, but not over a line that's already there.
  const free = Math.max(0, ...state.captions.lines.filter((l) => l.start < at).map((l) => Math.min(l.end, at)));
  const from = clamp(Math.min(at, Math.max(total - length, free)), 0, Math.max(0, total - 0.4));
  // Rounded down, never up: a line that starts after the frame on show can't be seen until the video plays.
  const start = Math.floor(from * 100 + 1e-6) / 100;
  // The next line ends this one, and this one ends the typed line it starts in. A line with its words timed keeps them.
  const next = Math.min(total, ...state.captions.lines.filter((l) => l.start >= start + 0.4).map((l) => l.start));
  const line: CaptionLine = { id: nextEditorId('cap'), start, end: Number(Math.min(next, start + length).toFixed(2)), text };
  const before = state.captions.lines.map((l) => (!l.words?.length && l.start <= start - 0.3 && l.end > start ? { ...l, end: start } : l));
  const lines = [...before, line].sort((a, b) => a.start - b.start);
  return { id: line.id, state: { ...state, captions: { ...state.captions, enabled: true, lines } } };
}

/** An empty caption in the first free moment from `at` on, or null when there is no room for one. */
export function nextCaption(state: QuickEditorState, at: number): { state: QuickEditorState; id: string } | null {
  const total = totalOutputDuration(state);
  const lines = [...state.captions.lines].sort((a, b) => a.start - b.start);
  let start = Math.max(0, at);
  for (const l of lines) if (l.start < start + 0.3 && l.end > start) start = l.end;
  const end = Math.min(start + 1.8, total, ...lines.filter((l) => l.start >= start).map((l) => l.start));
  if (end - start < 0.3) return null;
  const line: CaptionLine = { id: nextEditorId('cap'), start: Number(start.toFixed(2)), end: Number(end.toFixed(2)), text: '' };
  return { id: line.id, state: { ...state, captions: { ...state.captions, enabled: true, lines: [...lines, line].sort((a, b) => a.start - b.start) } } };
}

function shiftOutputTimes(state: QuickEditorState, delta: number): QuickEditorState {
  if (Math.abs(delta) < 1e-9) return state;
  const shift = (t: number) => Math.max(0, t + delta);
  return {
    ...state,
    effects: state.effects.map((eff) => ({ ...eff, start: shift(eff.start) })),
    captions: {
      ...state.captions,
      lines: state.captions.lines.map((line) => ({
        ...line,
        start: shift(line.start),
        end: shift(line.end),
        words: line.words?.map((word) => ({
          ...word,
          start: shift(word.start),
          end: shift(word.end),
        })),
      })),
    },
    audio: {
      ...state.audio,
      sfxCues: state.audio.sfxCues.map((cue) => ({ ...cue, time: shift(cue.time) })),
    },
    stickers: state.stickers.map((stk) => ({ ...stk, start: shift(stk.start), end: shift(stk.end) })),
  };
}

/**
 * Copies one source window to the front of the edit as a hook teaser. A second
 * call replaces the first hook. Effects, captions and sound cues move with the
 * clip so they stay on the moments they were placed on.
 */
export function addHookTeaser(
  state: QuickEditorState,
  sourceStart: number,
  seconds = HOOK_SECONDS,
): QuickEditorState {
  const length = Math.min(seconds, state.sourceDuration);
  const start = clamp(sourceStart, 0, Math.max(0, state.sourceDuration - length));
  const hook: TimelineSegment = {
    id: nextEditorId(HOOK_ID_PREFIX),
    sourceStart: start,
    sourceEnd: start + length,
    speed: 1,
    muted: false,
  };
  const oldHooks = state.segments.filter(isHookSegment);
  const oldDuration = oldHooks.reduce((sum, seg) => sum + segmentOutputDuration(seg), 0);
  const shifted = shiftOutputTimes(state, segmentOutputDuration(hook) - oldDuration);
  return {
    ...shifted,
    segments: [hook, ...state.segments.filter((seg) => !isHookSegment(seg))],
    selectedSegmentId: hook.id,
  };
}

/** Takes the hook back out and moves everything back to where it was. */
export function removeHookTeaser(state: QuickEditorState): QuickEditorState {
  const hooks = state.segments.filter(isHookSegment);
  const rest = state.segments.filter((seg) => !isHookSegment(seg));
  if (hooks.length === 0 || rest.length === 0) return state;
  const removed = hooks.reduce((sum, seg) => sum + segmentOutputDuration(seg), 0);
  return {
    ...shiftOutputTimes(state, -removed),
    segments: rest,
    selectedSegmentId: rest[0].id,
  };
}
