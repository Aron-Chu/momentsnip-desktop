// Pure DSP helpers for the /editor audio mix. They work on raw channel data so
// they run the same in an OfflineAudioContext render and in Node tests.

export type TimeRange = { start: number; end: number };

type Biquad = { b0: number; b1: number; b2: number; a1: number; a2: number };

const LOUDNESS_HOP_SEC = 0.1;
/** A 400 ms gating block is four 100 ms hops, which gives the 75% overlap. */
const BLOCK_HOPS = 4;
const ABSOLUTE_GATE_LUFS = -70;
const RELATIVE_GATE_LU = -10;
/** BS.1770 weights in Web Audio 5.1 order (L, R, C, LFE, Ls, Rs); the LFE is left out. */
const CHANNEL_WEIGHTS = [1, 1, 1, 0, 1.41, 1.41];

const BEAT_HOP_SEC = 0.023;
const BEAT_WINDOW_SEC = 0.5;
/** A hop must rise at least this many dB over the previous one to count as a hit. */
const BEAT_MIN_RISE_DB = 6;
/** Mean-square floor (-70 dBFS) so near-silent hops cannot produce huge dB jumps. */
const ENERGY_FLOOR = 1e-7;

function frameCount(channels: Float32Array[]): number {
  return channels.length === 0 ? 0 : Math.min(...channels.map((channel) => channel.length));
}

function powerToLufs(power: number): number {
  return -0.691 + 10 * Math.log10(power);
}

function lufsToPower(lufs: number): number {
  return 10 ** ((lufs + 0.691) / 10);
}

/** K-weighting from the BS.1770 analog prototypes via the bilinear transform (as libebur128), so any rate works. */
function kWeightingFilters(sampleRate: number): [Biquad, Biquad] {
  const shelfK = Math.tan((Math.PI * 1681.974450955533) / sampleRate);
  const shelfQ = 0.7071752369554196;
  const vh = 10 ** (3.999843853973347 / 20);
  const vb = vh ** 0.4996667741545416;
  const shelfA0 = 1 + shelfK / shelfQ + shelfK * shelfK;
  const shelf: Biquad = {
    b0: (vh + (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    b1: (2 * (shelfK * shelfK - vh)) / shelfA0,
    b2: (vh - (vb * shelfK) / shelfQ + shelfK * shelfK) / shelfA0,
    a1: (2 * (shelfK * shelfK - 1)) / shelfA0,
    a2: (1 - shelfK / shelfQ + shelfK * shelfK) / shelfA0,
  };

  const hpK = Math.tan((Math.PI * 38.13547087602444) / sampleRate);
  const hpQ = 0.5003270373238773;
  const hpA0 = 1 + hpK / hpQ + hpK * hpK;
  const highPass: Biquad = {
    b0: 1,
    b1: -2,
    b2: 1,
    a1: (2 * (hpK * hpK - 1)) / hpA0,
    a2: (1 - hpK / hpQ + hpK * hpK) / hpA0,
  };
  return [shelf, highPass];
}

function addKWeightedHopPowers(
  samples: Float32Array,
  hop: number,
  weight: number,
  filters: [Biquad, Biquad],
  hopPower: Float64Array,
): void {
  const [p, h] = filters;
  let p1 = 0;
  let p2 = 0;
  let h1 = 0;
  let h2 = 0;
  for (let hopIndex = 0; hopIndex < hopPower.length; hopIndex++) {
    let sum = 0;
    const end = (hopIndex + 1) * hop;
    for (let i = hopIndex * hop; i < end; i++) {
      const x = samples[i];
      const u = p.b0 * x + p1;
      p1 = p.b1 * x - p.a1 * u + p2;
      p2 = p.b2 * x - p.a2 * u;
      const y = h.b0 * u + h1;
      h1 = h.b1 * u - h.a1 * y + h2;
      h2 = h.b2 * u - h.a2 * y;
      sum += y * y;
    }
    hopPower[hopIndex] += weight * sum;
  }
}

/** ITU-R BS.1770-4 gated integrated loudness in LUFS; -Infinity for silence or under one 400 ms block. */
export function measureIntegratedLoudness(channels: Float32Array[], sampleRate: number): number {
  const hop = Math.round(sampleRate * LOUDNESS_HOP_SEC);
  const hopCount = hop > 0 ? Math.floor(frameCount(channels) / hop) : 0;
  const blockCount = hopCount - BLOCK_HOPS + 1;
  if (blockCount < 1) return -Infinity;

  const filters = kWeightingFilters(sampleRate);
  const hopPower = new Float64Array(hopCount);
  channels.forEach((samples, index) => {
    const weight = CHANNEL_WEIGHTS[index] ?? 1;
    if (weight > 0) addKWeightedHopPowers(samples, hop, weight, filters, hopPower);
  });

  const blockPower = new Float64Array(blockCount);
  for (let j = 0; j < blockCount; j++) {
    let sum = 0;
    for (let k = 0; k < BLOCK_HOPS; k++) sum += hopPower[j + k];
    blockPower[j] = sum / (hop * BLOCK_HOPS);
  }

  const meanAbove = (gate: number): number => {
    let sum = 0;
    let count = 0;
    for (const power of blockPower) {
      if (power > gate) {
        sum += power;
        count++;
      }
    }
    return count > 0 ? sum / count : 0;
  };

  const absoluteGate = lufsToPower(ABSOLUTE_GATE_LUFS);
  const absoluteMean = meanAbove(absoluteGate);
  if (absoluteMean === 0) return -Infinity;
  const relativeGate = absoluteMean * 10 ** (RELATIVE_GATE_LU / 10);
  return powerToLufs(meanAbove(Math.max(absoluteGate, relativeGate)));
}

/** Linear gain that brings `lufs` to `targetLufs`, lowered so the peak stays at or under `peakCeilingDb` dBFS. */
export function normalizationGain(
  lufs: number,
  targetLufs = -14,
  samplePeak = 1,
  peakCeilingDb = -1,
): number {
  if (!Number.isFinite(lufs)) return 1;
  const gain = 10 ** ((targetLufs - lufs) / 20);
  const ceiling = 10 ** (peakCeilingDb / 20);
  return samplePeak > 0 && samplePeak * gain > ceiling ? ceiling / samplePeak : gain;
}

export function samplePeak(channels: Float32Array[]): number {
  let peak = 0;
  for (const samples of channels) {
    for (let i = 0; i < samples.length; i++) {
      const magnitude = Math.abs(samples[i]);
      if (magnitude > peak) peak = magnitude;
    }
  }
  return peak;
}

/**
 * Mean square per window, averaged over channels rather than taken of their
 * sum, so opposite-polarity channels do not cancel. The last window may be shorter.
 */
function mixMeanSquares(channels: Float32Array[], windowLength: number): Float64Array {
  const n = frameCount(channels);
  const out = new Float64Array(Math.ceil(n / windowLength));
  const scale = 1 / channels.length;
  for (let w = 0; w < out.length; w++) {
    const start = w * windowLength;
    const end = Math.min(n, start + windowLength);
    let sum = 0;
    for (let i = start; i < end; i++) {
      for (const samples of channels) sum += samples[i] * samples[i] * scale;
    }
    out[w] = sum / (end - start);
  }
  return out;
}

/**
 * Onset times in seconds for transients (shots, yells, kicks), from the rise in
 * log energy per ~23 ms hop. `sensitivity` multiplies the local mean rise over
 * ~0.5 s, so a higher value keeps only stronger hits. Within `minSpacingSec`
 * the stronger hit wins.
 */
export function detectBeats(
  channels: Float32Array[],
  sampleRate: number,
  opts: { minSpacingSec?: number; sensitivity?: number } = {},
): number[] {
  const minSpacingSec = opts.minSpacingSec ?? 0.12;
  const sensitivity = opts.sensitivity ?? 1.5;
  const hop = Math.max(1, Math.round(sampleRate * BEAT_HOP_SEC));
  const meanSquares = mixMeanSquares(channels, hop);
  const m = meanSquares.length;
  if (m < 2) return [];

  const rise = new Float64Array(m);
  let previousDb = 10 * Math.log10(Math.max(meanSquares[0], ENERGY_FLOOR));
  for (let k = 1; k < m; k++) {
    const db = 10 * Math.log10(Math.max(meanSquares[k], ENERGY_FLOOR));
    rise[k] = Math.max(0, db - previousDb);
    previousDb = db;
  }

  const prefix = new Float64Array(m + 1);
  for (let k = 0; k < m; k++) prefix[k + 1] = prefix[k] + rise[k];
  const halfWindow = Math.max(1, Math.round((BEAT_WINDOW_SEC / 2) * (sampleRate / hop)));

  const beats: number[] = [];
  let lastStrength = 0;
  for (let k = 1; k < m; k++) {
    const strength = rise[k];
    const next = k + 1 < m ? rise[k + 1] : 0;
    if (!(strength > rise[k - 1] && strength >= next)) continue;
    const lo = Math.max(0, k - halfWindow);
    const hi = Math.min(m, k + halfWindow + 1);
    const localMean = (prefix[hi] - prefix[lo]) / (hi - lo);
    if (strength < Math.max(BEAT_MIN_RISE_DB, sensitivity * localMean)) continue;

    const time = (k * hop) / sampleRate;
    const last = beats.length - 1;
    if (last >= 0 && time - beats[last] < minSpacingSec) {
      if (strength > lastStrength) {
        beats[last] = time;
        lastStrength = strength;
      }
      continue;
    }
    beats.push(time);
    lastStrength = strength;
  }
  return beats;
}

/** Ranges where the channel-averaged RMS is above `thresholdDb` dBFS; gaps up to `holdSec` are bridged so a music duck does not pump between words. */
export function speechActivityRanges(
  channels: Float32Array[],
  sampleRate: number,
  opts: { thresholdDb?: number; windowSec?: number; holdSec?: number } = {},
): TimeRange[] {
  const thresholdDb = opts.thresholdDb ?? -38;
  const windowSec = opts.windowSec ?? 0.05;
  const holdSec = opts.holdSec ?? 0.25;
  const windowLength = Math.max(1, Math.round(windowSec * sampleRate));
  const n = frameCount(channels);
  const meanSquares = mixMeanSquares(channels, windowLength);
  const gate = 10 ** (thresholdDb / 10);

  const ranges: TimeRange[] = [];
  for (let w = 0; w < meanSquares.length; w++) {
    if (!(meanSquares[w] > gate)) continue;
    const start = (w * windowLength) / sampleRate;
    const end = Math.min(n, (w + 1) * windowLength) / sampleRate;
    const last = ranges[ranges.length - 1];
    if (last && start - last.end <= holdSec) last.end = end;
    else ranges.push({ start, end });
  }
  return ranges;
}

const SILENCE_WINDOW_SEC = 0.05;
/** Quiet means this many dB below the clip's loud level. */
const RELATIVE_SILENCE_DROP_DB = 20;
const RELATIVE_SILENCE_PERCENTILE = 0.9;
const RELATIVE_SILENCE_MIN_DB = -60;
const RELATIVE_SILENCE_MAX_DB = -30;

function silenceWindowSamples(sampleRate: number): number {
  return Math.max(256, Math.round(sampleRate * SILENCE_WINDOW_SEC));
}

/** Stretches of at least `minSilenceSeconds` whose 50 ms window RMS (channel power averaged) is below `thresholdDb` dBFS. */
export function silentRanges(
  channels: Float32Array[],
  sampleRate: number,
  thresholdDb: number,
  minSilenceSeconds = 0.45,
): TimeRange[] {
  const length = frameCount(channels);
  if (length === 0) return [];
  const windowSamples = silenceWindowSamples(sampleRate);
  // The same per-window power the threshold is taken from, so the two agree on what is quiet.
  const meanSquares = mixMeanSquares(channels, windowSamples);
  const thresholdPower = Math.pow(10, thresholdDb / 10);

  const regions: TimeRange[] = [];
  let silentStart: number | null = null;

  for (let w = 0; w < meanSquares.length; w += 1) {
    const windowTime = (w * windowSamples) / sampleRate;

    if (meanSquares[w] < thresholdPower) {
      if (silentStart === null) {
        silentStart = windowTime;
      }
    } else if (silentStart !== null) {
      if (windowTime - silentStart >= minSilenceSeconds) {
        regions.push({ start: silentStart, end: windowTime });
      }
      silentStart = null;
    }
  }

  if (silentStart !== null) {
    const endTime = length / sampleRate;
    if (endTime - silentStart >= minSilenceSeconds) {
      regions.push({ start: silentStart, end: endTime });
    }
  }

  return regions;
}

/**
 * The dead-air threshold for this clip: the 90th percentile of 50 ms window RMS
 * in dBFS, minus 20 dB, kept within [-60, -30]. Empty or all-zero audio gives -60.
 */
export function relativeSilenceThresholdDb(channels: Float32Array[], sampleRate: number): number {
  if (frameCount(channels) === 0) return RELATIVE_SILENCE_MIN_DB;
  const meanSquares = Array.from(mixMeanSquares(channels, silenceWindowSamples(sampleRate))).sort((a, b) => a - b);
  // Nearest rank, so on a clip of ten windows or fewer one loud window is not the loud level.
  const index = Math.max(0, Math.ceil(RELATIVE_SILENCE_PERCENTILE * meanSquares.length) - 1);
  const loud = meanSquares[index];
  if (!(loud > 0)) return RELATIVE_SILENCE_MIN_DB;
  const threshold = 10 * Math.log10(loud) - RELATIVE_SILENCE_DROP_DB;
  return Math.min(RELATIVE_SILENCE_MAX_DB, Math.max(RELATIVE_SILENCE_MIN_DB, threshold));
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Seeded stereo noise impulse for a ConvolverNode. The envelope is
 * (1 - t / length) ^ decay, which reaches zero at the end so the tail has no cut.
 */
export function makeReverbImpulse(
  sampleRate: number,
  seconds = 1.6,
  decay = 2.6,
  seed = 7,
): [Float32Array, Float32Array] {
  const length = Math.max(1, Math.round(sampleRate * seconds));
  const left = new Float32Array(length);
  const right = new Float32Array(length);
  const random = mulberry32(seed);
  for (let i = 0; i < length; i++) {
    const envelope = (1 - i / length) ** decay;
    left[i] = (random() * 2 - 1) * envelope;
    right[i] = (random() * 2 - 1) * envelope;
  }
  return [left, right];
}
