import {
  MusicBed,
  QuickEditorState,
  SfxCue,
  SfxKind,
  SilenceRegion,
  SpeedRampId,
  TimelineSegment,
  VoiceFxId,
  clamp,
  getSortedFreezeEffects,
  maskProfanity,
  outputTimeToSourceTime,
  segmentOutputDuration,
  segmentSourceOffset,
  segmentSpeedAt,
  sourceRangeToOutputRanges,
  totalOutputDuration,
} from './model.js';
import { scheduleLayers, soundSeconds } from './fx/sounds.js';
import { rampPlaybackCurve } from './speedRamp.js';
import {
  makeReverbImpulse,
  measureIntegratedLoudness,
  normalizationGain,
  samplePeak,
  silentRanges,
  speechActivityRanges,
} from './audioDsp.js';

export function computeWaveformBars(buffer: AudioBuffer | null, barCount = 96): number[] {
  const count = Math.max(8, barCount);
  if (!buffer || buffer.length === 0) {
    return Array.from({ length: count }, () => 0.12);
  }
  const ch0 = buffer.getChannelData(0);
  const step = Math.max(1, Math.floor(ch0.length / count));
  const peaks: number[] = [];
  let maxPeak = 0.001;

  for (let i = 0; i < count; i += 1) {
    const start = i * step;
    const end = Math.min(ch0.length, start + step);
    let peak = 0;
    const stride = Math.max(1, Math.floor((end - start) / 64));
    for (let j = start; j < end; j += stride) {
      const abs = Math.abs(ch0[j]);
      if (abs > peak) peak = abs;
    }
    peaks.push(peak);
    if (peak > maxPeak) maxPeak = peak;
  }

  return peaks.map((p) => clamp(p / maxPeak, 0.04, 1));
}

export function detectAudioSilences(
  buffer: AudioBuffer | null,
  thresholdDb = -36,
  minSilenceSeconds = 0.45,
): SilenceRegion[] {
  if (!buffer || buffer.length === 0) return [];
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, idx) => buffer.getChannelData(idx));
  return silentRanges(channels, buffer.sampleRate, thresholdDb, minSilenceSeconds);
}

function createNoiseBuffer(ctx: BaseAudioContext, durationSeconds: number): AudioBuffer {
  const sampleRate = ctx.sampleRate;
  const length = Math.max(1, Math.round(sampleRate * durationSeconds));
  const buf = ctx.createBuffer(1, length, sampleRate);
  const data = buf.getChannelData(0);
  // Deterministic LCG PRNG for reproducible render output
  let seed = 0x51a7b3c9;
  for (let i = 0; i < length; i += 1) {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    data[i] = (seed / 0xffffffff) * 2 - 1;
  }
  return buf;
}

export function scheduleSingleSfx(
  ctx: BaseAudioContext,
  destination: AudioNode,
  kind: SfxKind,
  startTime: number,
  volume: number,
): void {
  const t = Math.max(0, startTime);
  const vol = clamp(volume, 0.05, 1.5);

  if (scheduleLayers(ctx, destination, kind, t, vol, createNoiseBuffer)) return;

  if (kind === 'bass_boom') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, t);
    osc.frequency.exponentialRampToValueAtTime(38, t + 0.34);
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.75 * vol, t + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.48);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(t);
    osc.stop(t + 0.5);
    return;
  }

  if (kind === 'whoosh') {
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, 0.36);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 1.6;
    filter.frequency.setValueAtTime(280, t);
    filter.frequency.exponentialRampToValueAtTime(2400, t + 0.16);
    filter.frequency.exponentialRampToValueAtTime(360, t + 0.35);

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.45 * vol, t + 0.14);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.36);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    src.start(t);
    src.stop(t + 0.37);
    return;
  }

  if (kind === 'pop') {
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(360, t);
    osc.frequency.exponentialRampToValueAtTime(860, t + 0.055);
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.linearRampToValueAtTime(0.5 * vol, t + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.001, t + 0.09);
    osc.connect(gain);
    gain.connect(destination);
    osc.start(t);
    osc.stop(t + 0.1);
    return;
  }

  if (kind === 'riser') {
    const src = ctx.createBufferSource();
    src.buffer = createNoiseBuffer(ctx, 0.75);
    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.Q.value = 2.8;
    filter.frequency.setValueAtTime(220, t);
    filter.frequency.exponentialRampToValueAtTime(3400, t + 0.72);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.001, t);
    gain.gain.exponentialRampToValueAtTime(0.42 * vol, t + 0.7);
    gain.gain.linearRampToValueAtTime(0.001, t + 0.74);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(destination);
    src.start(t);
    src.stop(t + 0.75);
    return;
  }

  // 'glitch'
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = 'square';
  osc.frequency.setValueAtTime(920, t);
  osc.frequency.setValueAtTime(310, t + 0.04);
  osc.frequency.setValueAtTime(1280, t + 0.08);
  osc.frequency.setValueAtTime(220, t + 0.12);
  gain.gain.setValueAtTime(0.28 * vol, t);
  gain.gain.exponentialRampToValueAtTime(0.001, t + 0.17);
  osc.connect(gain);
  gain.connect(destination);
  osc.start(t);
  osc.stop(t + 0.18);
}

export function playPreviewSfx(kind: SfxKind, volume = 0.85): void {
  if (typeof AudioContext === 'undefined') return;
  const ctx = new AudioContext();
  scheduleSingleSfx(ctx, ctx.destination, kind, ctx.currentTime + 0.01, volume);
  setTimeout(() => {
    void ctx.close().catch(() => {});
  }, soundSeconds(kind) * 1000 + 250);
}

function buildVoiceBoostChain(
  ctx: BaseAudioContext,
  destination: AudioNode,
): AudioNode {
  const highpass = ctx.createBiquadFilter();
  highpass.type = 'highpass';
  highpass.frequency.value = 80;

  const presence = ctx.createBiquadFilter();
  presence.type = 'peaking';
  presence.frequency.value = 3000;
  presence.Q.value = 1.1;
  presence.gain.value = 3.5;

  const compressor = ctx.createDynamicsCompressor();
  compressor.threshold.value = -18;
  compressor.knee.value = 12;
  compressor.ratio.value = 3.2;
  compressor.attack.value = 0.008;
  compressor.release.value = 0.16;

  highpass.connect(presence);
  presence.connect(compressor);
  compressor.connect(destination);
  return highpass;
}

/** tanh soft clip with unity gain for quiet input; a higher `drive` bends sooner. */
function softClipCurve(drive: number) {
  const size = 2048;
  const curve = new Float32Array(size);
  for (let i = 0; i < size; i += 1) {
    const x = (i / (size - 1)) * 2 - 1;
    curve[i] = Math.tanh(drive * x) / drive;
  }
  return curve;
}

function buildVoiceFxChain(
  ctx: BaseAudioContext,
  fx: VoiceFxId,
  destination: AudioNode,
): AudioNode {
  // Web Audio reads lowpass/highpass Q as resonance in dB: 0 is a mild bump at the cutoff, 3 a radio honk.
  const filter = (type: BiquadFilterType, frequency: number, q = 0): BiquadFilterNode => {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.Q.value = q;
    return node;
  };
  const shelf = (type: 'lowshelf' | 'highshelf', frequency: number, gainDb: number): BiquadFilterNode => {
    const node = ctx.createBiquadFilter();
    node.type = type;
    node.frequency.value = frequency;
    node.gain.value = gainDb;
    return node;
  };
  const shaper = (drive: number): WaveShaperNode => {
    const node = ctx.createWaveShaper();
    node.curve = softClipCurve(drive);
    node.oversample = '2x';
    return node;
  };
  const trim = (value: number): GainNode => {
    const node = ctx.createGain();
    node.gain.value = value;
    return node;
  };
  const chain = (nodes: AudioNode[]): AudioNode => {
    for (let i = 0; i < nodes.length - 1; i += 1) nodes[i].connect(nodes[i + 1]);
    nodes[nodes.length - 1].connect(destination);
    return nodes[0];
  };

  switch (fx) {
    case 'comms_radio': {
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -24;
      compressor.knee.value = 6;
      compressor.ratio.value = 4;
      compressor.attack.value = 0.003;
      compressor.release.value = 0.1;
      // The band and the compressor take level out; the trim brings it back.
      return chain([filter('highpass', 300), filter('lowpass', 3400), shaper(2.5), compressor, trim(2)]);
    }
    case 'megaphone':
      return chain([filter('highpass', 500, 3), filter('lowpass', 4000, 3), shaper(5), trim(1.8)]);
    case 'deep_bass':
      // An EQ voice: the pitch stays where it is.
      return chain([shelf('lowshelf', 140, 8), shelf('highshelf', 4500, -4), trim(0.8)]);
    case 'reverb': {
      const input = ctx.createGain();
      const convolver = ctx.createConvolver();
      const [left, right] = makeReverbImpulse(ctx.sampleRate);
      const impulse = ctx.createBuffer(2, left.length, ctx.sampleRate);
      impulse.getChannelData(0).set(left);
      impulse.getChannelData(1).set(right);
      convolver.buffer = impulse;
      const wet = trim(0.35);
      input.connect(destination);
      input.connect(convolver);
      convolver.connect(wet);
      wet.connect(destination);
      return input;
    }
    case 'none':
    default:
      return destination;
  }
}

export function resampleToMono16k(buffer: AudioBuffer): Float32Array {
  const targetRate = 16000;
  const targetLength = Math.max(1, Math.round(buffer.duration * targetRate));
  const output = new Float32Array(targetLength);
  const channelCount = buffer.numberOfChannels;
  const ratio = buffer.sampleRate / targetRate;
  const channels = Array.from({ length: channelCount }, (_, idx) => buffer.getChannelData(idx));
  const sampleAt = (data: Float32Array, i: number): number => {
    const srcIdx = i * ratio;
    const idx0 = Math.floor(srcIdx);
    const idx1 = Math.min(buffer.length - 1, idx0 + 1);
    const s0 = data[idx0] ?? 0;
    const s1 = data[idx1] ?? 0;
    return s0 + (s1 - s0) * (srcIdx - idx0);
  };
  const channelPower = channels.map(() => 0);
  let mixPower = 0;

  for (let i = 0; i < targetLength; i += 1) {
    let sum = 0;
    for (let c = 0; c < channelCount; c += 1) {
      const sample = sampleAt(channels[c], i);
      channelPower[c] += sample * sample;
      sum += sample;
    }
    output[i] = sum / channelCount;
    mixPower += output[i] * output[i];
  }

  // Opposite-polarity channels (R = -L) average to silence and Whisper would hear
  // nothing. When the mix sits 20 dB under its loudest channel, use that channel.
  if (channelCount > 1) {
    const loudest = channelPower.indexOf(Math.max(...channelPower));
    if (channelPower[loudest] > 0 && mixPower < channelPower[loudest] * 0.01) {
      for (let i = 0; i < targetLength; i += 1) output[i] = sampleAt(channels[loudest], i);
    }
  }
  return output;
}

const MUSIC_DUCK_LEVEL = 0.25;
const MUSIC_DUCK_ATTACK = 0.12;
const MUSIC_DUCK_RELEASE = 0.4;
const BLEEP_RAMP = 0.01;
const BLEEP_LEVEL = 0.22;
const BLEEP_HZ = 1000;
const TARGET_LUFS = -14;
/** jump_cut changes speed within a few ms, so the rate curve needs points that close together. */
const RAMP_CURVE_POINTS_PER_SECOND = 250;

/** Playback rates across one chunk of a ramped segment, for setValueCurveAtTime. */
function rampCurveForChunk(
  seg: TimelineSegment,
  ramp: SpeedRampId,
  localStart: number,
  localDuration: number,
  segDuration: number,
): Float32Array {
  const count = clamp(Math.ceil(localDuration * RAMP_CURVE_POINTS_PER_SECOND), 256, 8192);
  if (localStart <= 1e-6 && Math.abs(localDuration - segDuration) <= 1e-6) {
    return rampPlaybackCurve(ramp, Math.max(0, seg.sourceEnd - seg.sourceStart), count);
  }
  // A freeze splits the segment, so sample only this piece of the ramp.
  const curve = new Float32Array(count);
  for (let k = 0; k < count; k += 1) {
    curve[k] = segmentSpeedAt(seg, localStart + (k / (count - 1)) * localDuration);
  }
  return curve;
}

/**
 * Ranges clipped to [0, limit], sorted, and joined where they are `gap` or less
 * apart, so the gain ramps around neighbouring ranges never overlap.
 */
function mergeRanges(ranges: SilenceRegion[], limit: number, gap: number): SilenceRegion[] {
  const clipped = ranges
    .map((r) => ({ start: Math.max(0, r.start), end: Math.min(limit, r.end) }))
    .filter((r) => Number.isFinite(r.start) && Number.isFinite(r.end) && r.end > r.start)
    .sort((a, b) => a.start - b.start);
  const merged: SilenceRegion[] = [];
  for (const r of clipped) {
    const last = merged[merged.length - 1];
    if (last && r.start - last.end <= gap) last.end = Math.max(last.end, r.end);
    else merged.push(r);
  }
  return merged;
}

/**
 * Holds `param` at `held` across each range and at `rest` elsewhere, ramping
 * over `lead` before a range and `tail` after it. The ranges must come from
 * mergeRanges with a gap of at least lead + tail, so every event lands after
 * the one before it.
 */
function scheduleHolds(
  param: AudioParam,
  ranges: SilenceRegion[],
  rest: number,
  held: number,
  lead: number,
  tail: number,
): void {
  param.setValueAtTime(rest, 0);
  for (const { start, end } of ranges) {
    const rampStart = Math.max(0, start - lead);
    if (rampStart < start) {
      param.setValueAtTime(rest, rampStart);
      param.linearRampToValueAtTime(held, start);
    } else {
      param.setValueAtTime(held, start);
    }
    param.setValueAtTime(held, end);
    param.linearRampToValueAtTime(rest, end + tail);
  }
}

function isMutedAt(state: QuickEditorState, outputTime: number): boolean {
  return outputTimeToSourceTime(state, outputTime).segment?.muted === true;
}

/** Output-time ranges where the source voice talks, leaving out muted segments. */
function voiceOutputRanges(sourceAudio: AudioBuffer, state: QuickEditorState): SilenceRegion[] {
  const channels = Array.from({ length: sourceAudio.numberOfChannels }, (_, idx) =>
    sourceAudio.getChannelData(idx),
  );
  const ranges: SilenceRegion[] = [];
  for (const speech of speechActivityRanges(channels, sourceAudio.sampleRate)) {
    for (const piece of sourceRangeToOutputRanges(state, speech.start, speech.end)) {
      if (!isMutedAt(state, (piece.start + piece.end) / 2)) ranges.push(piece);
    }
  }
  return ranges;
}

/** Output-time spans of timed caption words that the profanity mask changes. */
function maskedWordRanges(state: QuickEditorState): SilenceRegion[] {
  const ranges: SilenceRegion[] = [];
  for (const line of state.captions.lines) {
    for (const word of line.words ?? []) {
      if (!(word.end > word.start) || maskProfanity(word.text) === word.text) continue;
      if (!isMutedAt(state, (word.start + word.end) / 2)) {
        ranges.push({ start: word.start, end: word.end });
      }
    }
  }
  return ranges;
}

function scheduleMusicBed(
  ctx: BaseAudioContext,
  destination: AudioNode,
  music: AudioBuffer,
  bed: MusicBed,
  outDuration: number,
  voiceRanges: SilenceRegion[],
): void {
  const end = bed.loop ? outDuration : Math.min(outDuration, music.duration);
  if (!(end > 0.01)) return;
  const seconds = (value: number): number => (Number.isFinite(value) ? Math.max(0, value) : 0);
  const volume = Number.isFinite(bed.volume) ? clamp(bed.volume, 0, 1.5) : 1;
  let fadeIn = seconds(bed.fadeIn);
  let fadeOut = seconds(bed.fadeOut);
  if (fadeIn + fadeOut > end) {
    const scale = end / (fadeIn + fadeOut);
    fadeIn *= scale;
    fadeOut *= scale;
  }

  const source = ctx.createBufferSource();
  source.buffer = music;
  source.loop = bed.loop;

  const fade = ctx.createGain();
  if (fadeIn > 0) {
    fade.gain.setValueAtTime(0, 0);
    fade.gain.linearRampToValueAtTime(volume, fadeIn);
  } else {
    fade.gain.setValueAtTime(volume, 0);
  }
  if (fadeOut > 0) {
    fade.gain.setValueAtTime(volume, Math.max(fadeIn, end - fadeOut));
    fade.gain.linearRampToValueAtTime(0, end);
  }

  // The duck gets its own node so its events never interleave with the fades.
  const duck = ctx.createGain();
  const ducked = mergeRanges(voiceRanges, end, MUSIC_DUCK_ATTACK + MUSIC_DUCK_RELEASE);
  if (ducked.length > 0) {
    scheduleHolds(duck.gain, ducked, 1, MUSIC_DUCK_LEVEL, MUSIC_DUCK_ATTACK, MUSIC_DUCK_RELEASE);
  }

  source.connect(fade);
  fade.connect(duck);
  duck.connect(destination);
  source.start(0);
  source.stop(end);
}

/** Scales `buffer` in place to TARGET_LUFS under the peak ceiling; silence is left alone. */
function normalizeLoudness(buffer: AudioBuffer): void {
  const channels = Array.from({ length: buffer.numberOfChannels }, (_, idx) =>
    buffer.getChannelData(idx),
  );
  const lufs = measureIntegratedLoudness(channels, buffer.sampleRate);
  if (!Number.isFinite(lufs)) return;
  const gain = normalizationGain(lufs, TARGET_LUFS, samplePeak(channels));
  for (const samples of channels) {
    for (let i = 0; i < samples.length; i += 1) samples[i] *= gain;
  }
}

/** The fade at a join where the voice jumps: long enough to remove the click, too short to hear as a fade. */
export const JOIN_FADE_SECONDS = 0.004;
/** Two chunks closer than this, in output and in source time, play as one run of the source. */
const JOIN_TOLERANCE = 0.0001;

/** A stretch of the source voice on the output timeline, as the mixer plays it. */
export type VoiceChunk = {
  segment: TimelineSegment;
  /** Output seconds where the chunk starts, and how long it plays. */
  outStart: number;
  outDuration: number;
  /** Source seconds where it starts, and how many source seconds it plays. */
  sourceStart: number;
  sourceSpan: number;
  /** Seconds into the segment's own output time, freezes left out. */
  localStart: number;
  /** Output seconds of fade at each end: 0 where the voice runs on unbroken. */
  fadeIn: number;
  fadeOut: number;
};

/**
 * The voice chunks of `state`: one per unmuted segment, split around freeze
 * frames. A chunk fades in where the voice before it was something else (a cut,
 * a freeze, a muted part, a trimmed start) and fades out likewise; where one
 * chunk carries straight on into the next in the source, there is no fade.
 */
export function planVoiceChunks(state: QuickEditorState, sourceDuration: number): VoiceChunk[] {
  const freezes = getSortedFreezeEffects(state.effects, state.segments);
  const chunks: VoiceChunk[] = [];
  let baseCursor = 0;

  for (const seg of state.segments) {
    const segDur = segmentOutputDuration(seg);
    if (seg.muted || segDur <= 0.01) {
      baseCursor += segDur;
      continue;
    }

    // Walk sub-slices of this segment skipping around any inserted freezes
    let consumedBase = 0;
    while (consumedBase < segDur - 0.002) {
      const currentBase = baseCursor + consumedBase;
      let priorFreezeShift = 0;
      let nextFreezeBase: number | null = null;

      for (const f of freezes) {
        const fDur = f.outputEnd - f.outputStart;
        const fBasePos = f.outputStart - priorFreezeShift;
        if (fBasePos <= currentBase + 0.0005) {
          priorFreezeShift += fDur;
        } else {
          nextFreezeBase = fBasePos;
          break;
        }
      }

      const chunkEndBase =
        nextFreezeBase !== null ? Math.min(baseCursor + segDur, nextFreezeBase) : baseCursor + segDur;
      const chunkOutDur = Math.max(0, chunkEndBase - currentBase);

      if (chunkOutDur > 0.005) {
        const localSrcStart = segmentSourceOffset(seg, consumedBase);
        const srcOffset = clamp(seg.sourceStart + localSrcStart, 0, Math.max(0, sourceDuration - 0.02));
        const srcSpan = Math.min(
          segmentSourceOffset(seg, consumedBase + chunkOutDur) - localSrcStart,
          Math.max(0.01, sourceDuration - srcOffset),
        );
        chunks.push({
          segment: seg,
          outStart: currentBase + priorFreezeShift,
          outDuration: chunkOutDur,
          sourceStart: srcOffset,
          sourceSpan: srcSpan,
          localStart: consumedBase,
          fadeIn: 0,
          fadeOut: 0,
        });
      }

      // Freeze windows hold no source voice; the next chunk starts after them.
      consumedBase += Math.max(chunkOutDur, 0.002);
    }

    baseCursor += segDur;
  }

  const runsOn = (a: VoiceChunk, b: VoiceChunk) =>
    Math.abs(a.outStart + a.outDuration - b.outStart) <= JOIN_TOLERANCE &&
    Math.abs(a.sourceStart + a.sourceSpan - b.sourceStart) <= JOIN_TOLERANCE;
  chunks.forEach((chunk, i) => {
    const fade = Math.min(JOIN_FADE_SECONDS, chunk.outDuration / 2);
    const before = chunks[i - 1];
    const after = chunks[i + 1];
    // The source's own first and last samples need no fade: nothing was cut there.
    if (!(before && runsOn(before, chunk)) && chunk.sourceStart > JOIN_TOLERANCE) chunk.fadeIn = fade;
    if (!(after && runsOn(chunk, after)) && chunk.sourceStart + chunk.sourceSpan < sourceDuration - JOIN_TOLERANCE) {
      chunk.fadeOut = fade;
    }
  });
  return chunks;
}

/** A gain that fades the chunk in and out at its joins, or `destination` itself where it has none. */
function joinEnvelope(ctx: BaseAudioContext, chunk: VoiceChunk, destination: AudioNode): AudioNode {
  if (chunk.fadeIn <= 0 && chunk.fadeOut <= 0) return destination;
  const envelope = ctx.createGain();
  const end = chunk.outStart + chunk.outDuration;
  if (chunk.fadeIn > 0) {
    envelope.gain.setValueAtTime(0, chunk.outStart);
    envelope.gain.linearRampToValueAtTime(1, chunk.outStart + chunk.fadeIn);
  } else {
    envelope.gain.setValueAtTime(1, chunk.outStart);
  }
  if (chunk.fadeOut > 0) {
    envelope.gain.setValueAtTime(1, end - chunk.fadeOut);
    envelope.gain.linearRampToValueAtTime(0, end);
  }
  envelope.connect(destination);
  return envelope;
}

/**
 * The rate and channels renderMixedAudioBuffer mixes at, or null when the clip
 * has nothing to hear. The exporter checks this against the encoder before it
 * renders anything.
 */
export function mixedAudioFormat(
  sourceAudio: AudioBuffer | null,
  state: QuickEditorState,
  music?: AudioBuffer | null,
): { sampleRate: number; numberOfChannels: number } | null {
  const hasPlayableSource = sourceAudio !== null && state.segments.some((seg) => !seg.muted);
  const musicBuffer = state.audio.music && music && music.duration > 0 ? music : null;
  if (!hasPlayableSource && state.audio.sfxCues.length === 0 && !musicBuffer) return null;
  return {
    sampleRate: sourceAudio?.sampleRate ?? musicBuffer?.sampleRate ?? 48000,
    numberOfChannels: Math.min(2, Math.max(1, sourceAudio?.numberOfChannels ?? 2, musicBuffer?.numberOfChannels ?? 1)),
  };
}

/** `sampleRate` overrides the mix rate, for an encoder that can't take the source's own. */
export async function renderMixedAudioBuffer(
  sourceAudio: AudioBuffer | null,
  state: QuickEditorState,
  music?: AudioBuffer | null,
  sampleRateOverride?: number,
): Promise<AudioBuffer | null> {
  const cues: SfxCue[] = state.audio.sfxCues;
  const bed = state.audio.music;
  const musicBuffer = bed && music && music.duration > 0 ? music : null;
  const format = mixedAudioFormat(sourceAudio, state, music);
  if (!format) {
    return null;
  }

  const outDuration = Math.max(0.1, totalOutputDuration(state));
  const sampleRate = sampleRateOverride ?? format.sampleRate;
  const { numberOfChannels } = format;
  const totalSamples = Math.max(1, Math.ceil(outDuration * sampleRate));

  const offline = new OfflineAudioContext(numberOfChannels, totalSamples, sampleRate);
  const masterGain = offline.createGain();
  masterGain.gain.value = clamp(state.audio.masterVolume, 0, 1.5);
  masterGain.connect(offline.destination);

  const speechGain = offline.createGain();
  speechGain.gain.setValueAtTime(1, 0);

  if (state.audio.autoDuckSfx) {
    // Overlapping cues share one duck; separate envelopes interleave, so an earlier
    // cue's release would lift the voice under a later cue and snap it back down.
    const ducks = cues
      .map((cue) => {
        const t = clamp(cue.time, 0, outDuration);
        const dur = soundSeconds(cue.kind);
        return { t, hold: Math.min(outDuration, t + dur * 0.7), end: Math.min(outDuration, t + dur + 0.08) };
      })
      .sort((a, b) => a.t - b.t);
    const merged: typeof ducks = [];
    for (const duck of ducks) {
      const last = merged[merged.length - 1];
      if (last && duck.t - 0.02 <= last.end) {
        last.hold = Math.max(last.hold, duck.hold);
        last.end = Math.max(last.end, duck.end);
      } else {
        merged.push(duck);
      }
    }
    for (const { t, hold, end } of merged) {
      speechGain.gain.setValueAtTime(1, Math.max(0, t - 0.02));
      speechGain.gain.linearRampToValueAtTime(0.62, t + 0.02);
      speechGain.gain.setValueAtTime(0.62, hold);
      speechGain.gain.linearRampToValueAtTime(1, end);
    }
  }

  const fxEntry = buildVoiceFxChain(offline, state.audio.voiceFx, masterGain);
  const voiceEntry: AudioNode = state.audio.voiceBoost
    ? buildVoiceBoostChain(offline, fxEntry)
    : fxEntry;

  const bleepRanges =
    sourceAudio && state.captions.bleep && state.captions.profanityMask
      ? mergeRanges(maskedWordRanges(state), outDuration, BLEEP_RAMP * 2)
      : [];
  if (bleepRanges.length > 0) {
    // Gate ahead of the voice chain, so a masked word never feeds the reverb tail.
    const gate = offline.createGain();
    scheduleHolds(gate.gain, bleepRanges, 1, 0, BLEEP_RAMP, BLEEP_RAMP);
    speechGain.connect(gate);
    gate.connect(voiceEntry);

    const beep = offline.createOscillator();
    beep.type = 'sine';
    beep.frequency.value = BLEEP_HZ;
    const beepGain = offline.createGain();
    scheduleHolds(beepGain.gain, bleepRanges, 0, BLEEP_LEVEL, BLEEP_RAMP, BLEEP_RAMP);
    beep.connect(beepGain);
    beepGain.connect(masterGain);
    beep.start(0);
    beep.stop(outDuration);
  } else {
    speechGain.connect(voiceEntry);
  }

  if (sourceAudio) {
    for (const chunk of planVoiceChunks(state, sourceAudio.duration)) {
      const seg = chunk.segment;
      const node = offline.createBufferSource();
      node.buffer = sourceAudio;
      if (seg.ramp) {
        // No .value write first: it would be an event inside the curve's span, which throws.
        node.playbackRate.setValueCurveAtTime(
          rampCurveForChunk(seg, seg.ramp, chunk.localStart, chunk.outDuration, segmentOutputDuration(seg)),
          chunk.outStart,
          chunk.outDuration,
        );
      } else {
        node.playbackRate.value = clamp(seg.speed, 0.25, 4);
      }
      node.connect(joinEnvelope(offline, chunk, speechGain));
      // start()'s duration counts buffer seconds, whatever the playback rate.
      node.start(chunk.outStart, chunk.sourceStart, chunk.sourceSpan);
      if (seg.ramp) {
        // The curve is linear between points, so its integral can miss the span by a hair; never overrun the chunk.
        node.stop(chunk.outStart + chunk.outDuration);
      }
    }
  }

  for (const cue of cues) {
    if (cue.time < 0 || cue.time > outDuration + 0.2) continue;
    scheduleSingleSfx(offline, masterGain, cue.kind, cue.time, cue.volume);
  }

  if (bed && musicBuffer) {
    const voiceRanges =
      bed.duckUnderVoice && sourceAudio ? voiceOutputRanges(sourceAudio, state) : [];
    scheduleMusicBed(offline, masterGain, musicBuffer, bed, outDuration, voiceRanges);
  }

  const rendered = await offline.startRendering();
  if (state.audio.normalize) normalizeLoudness(rendered);
  return rendered;
}
