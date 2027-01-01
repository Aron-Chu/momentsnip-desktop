// Velocity speed ramps (preset speed curves) for one timeline segment.
//
// A ramp is a speed curve v(p) over the normalized SOURCE position p in [0, 1]
// of the segment (speed > 1 is fast, < 1 is slow motion). With a source span
// S = sourceEnd - sourceStart, the segment plays for S * integral_0^1 dp / v(p)
// seconds of output. Each preset gets one precomputed cumulative table of that
// integral, so output -> source lookups are a binary search plus a lerp.

export type SpeedRampId = 'montage' | 'hero' | 'bullet' | 'jump_cut' | 'flash_in';

export interface SpeedRampPoint {
  p: number;
  v: number;
}

export const RAMP_MIN_SPEED = 0.2;
export const RAMP_MAX_SPEED = 5;

// Width of a jump_cut step: two keyframes this close read as an instant change
// while keeping v(p) continuous for the integral table (about 4 table steps).
const STEP = 0.008;

// Keyframes run from p = 0 to p = 1 in ascending p and are joined by smoothstep.
// The lookup tables are cached per preset, so treat these as constants.
export const SPEED_RAMP_PRESETS: Record<SpeedRampId, { label: string; points: Array<SpeedRampPoint> }> = {
  montage: {
    label: 'Montage',
    points: [
      { p: 0, v: 2.2 },
      { p: 0.4, v: 0.6 },
      { p: 0.6, v: 0.6 },
      { p: 1, v: 2.2 },
    ],
  },
  hero: {
    label: 'Hero',
    points: [
      { p: 0, v: 1 },
      { p: 0.3, v: 0.35 },
      { p: 0.7, v: 0.35 },
      { p: 1, v: 1 },
    ],
  },
  bullet: {
    label: 'Bullet',
    points: [
      { p: 0, v: 2.5 },
      { p: 0.42, v: 0.2 },
      { p: 0.58, v: 0.2 },
      { p: 1, v: 2.5 },
    ],
  },
  jump_cut: {
    label: 'Jump Cut',
    points: [
      { p: 0, v: 1 },
      { p: 0.25, v: 1 },
      { p: 0.25 + STEP, v: 3 },
      { p: 0.5, v: 3 },
      { p: 0.5 + STEP, v: 1 },
      { p: 0.75, v: 1 },
      { p: 0.75 + STEP, v: 3 },
      { p: 1, v: 3 },
    ],
  },
  flash_in: {
    label: 'Flash In',
    points: [
      { p: 0, v: 4 },
      { p: 0.35, v: 1 },
      { p: 1, v: 1 },
    ],
  },
};

const TABLE_STEPS = 512;

interface RampTable {
  /** integral_0^1 dp / v(p): output seconds per source second, on average. */
  total: number;
  /** Normalized cumulative output time at p = i / TABLE_STEPS; cum[0] = 0, cum[N] = 1. */
  cum: Float64Array;
}

const tableCache = new Map<SpeedRampId, RampTable>();

function clamp(value: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, value));
}

function clampSpeed(v: number): number {
  return clamp(Number.isFinite(v) ? v : 1, RAMP_MIN_SPEED, RAMP_MAX_SPEED);
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

/** Speed at normalized source position p in [0, 1], clamped to [0.2, 5]. */
export function speedAtSourcePos(id: SpeedRampId, p: number): number {
  const points = SPEED_RAMP_PRESETS[id].points;
  const x = clamp(Number.isFinite(p) ? p : 0, 0, 1);
  if (x <= points[0].p) return clampSpeed(points[0].v);
  for (let i = 1; i < points.length; i += 1) {
    const b = points[i];
    if (x < b.p) {
      const a = points[i - 1];
      const width = b.p - a.p;
      if (width <= 0) return clampSpeed(b.v);
      const s = smoothstep((x - a.p) / width);
      return clampSpeed(a.v + (b.v - a.v) * s);
    }
  }
  return clampSpeed(points[points.length - 1].v);
}

function rampTable(id: SpeedRampId): RampTable {
  const cached = tableCache.get(id);
  if (cached) return cached;

  const n = TABLE_STEPS;
  const h = 1 / n;
  const cum = new Float64Array(n + 1);
  let acc = 0;
  let fa = 1 / speedAtSourcePos(id, 0);
  for (let i = 0; i < n; i += 1) {
    const a = i * h;
    const fm = 1 / speedAtSourcePos(id, a + h / 2);
    const fb = 1 / speedAtSourcePos(id, a + h);
    acc += (h / 6) * (fa + 4 * fm + fb); // Simpson's rule per step
    cum[i + 1] = acc;
    fa = fb;
  }
  for (let i = 1; i <= n; i += 1) cum[i] /= acc;
  cum[n] = 1;

  const table: RampTable = { total: acc, cum };
  tableCache.set(id, table);
  return table;
}

/** Normalized output position u in [0, 1] -> normalized source position p in [0, 1]. */
function sourcePosAtOutputFraction(id: SpeedRampId, u: number): number {
  const { cum } = rampTable(id);
  const x = clamp(Number.isFinite(u) ? u : 0, 0, 1);
  if (x <= 0) return 0;
  if (x >= 1) return 1;
  // Largest i with cum[i] <= x, i in [0, N - 1].
  let lo = 0;
  let hi = TABLE_STEPS;
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1;
    if (cum[mid] <= x) lo = mid;
    else hi = mid;
  }
  const span = cum[lo + 1] - cum[lo];
  const frac = span > 0 ? (x - cum[lo]) / span : 0;
  return (lo + frac) / TABLE_STEPS;
}

function validSpan(sourceSpan: number): number {
  return Number.isFinite(sourceSpan) && sourceSpan > 0 ? sourceSpan : 0;
}

/** Output seconds the segment plays for: S * integral_0^1 dp / v(p). */
export function rampOutputDuration(id: SpeedRampId, sourceSpan: number): number {
  return validSpan(sourceSpan) * rampTable(id).total;
}

/** Output offset inside the segment -> source offset, monotonic, clamped to [0, sourceSpan]. */
export function rampSourceOffsetAt(id: SpeedRampId, sourceSpan: number, outputOffset: number): number {
  const span = validSpan(sourceSpan);
  const duration = rampOutputDuration(id, span);
  if (duration <= 0) return 0;
  return clamp(sourcePosAtOutputFraction(id, outputOffset / duration) * span, 0, span);
}

/** Instantaneous speed (video.playbackRate) at an output offset inside the segment. */
export function rampSpeedAtOutput(id: SpeedRampId, sourceSpan: number, outputOffset: number): number {
  const span = validSpan(sourceSpan);
  if (span <= 0) return speedAtSourcePos(id, 0);
  return speedAtSourcePos(id, rampSourceOffsetAt(id, span, outputOffset) / span);
}

/**
 * Speeds sampled evenly over the segment's OUTPUT duration, first sample at 0
 * and last at the end, for AudioParam.setValueCurveAtTime(curve, start, duration).
 */
export function rampPlaybackCurve(id: SpeedRampId, sourceSpan: number, samples = 64): Float32Array {
  const count = Math.max(2, Math.floor(Number.isFinite(samples) ? samples : 64));
  const duration = rampOutputDuration(id, sourceSpan);
  const curve = new Float32Array(count);
  for (let k = 0; k < count; k += 1) {
    const u = k / (count - 1);
    curve[k] = duration > 0
      ? rampSpeedAtOutput(id, sourceSpan, u * duration)
      : speedAtSourcePos(id, sourcePosAtOutputFraction(id, u));
  }
  return curve;
}

/**
 * SVG path `d` of speed (y, higher = faster, log scale 0.2..5) against
 * normalized output time (x), for a small preset preview.
 */
export function rampCurvePath(id: SpeedRampId, width: number, height: number): string {
  const w = Number.isFinite(width) && width > 0 ? width : 0;
  const h = Number.isFinite(height) && height > 0 ? height : 0;
  const logRange = Math.log(RAMP_MAX_SPEED / RAMP_MIN_SPEED);
  const steps = 96;
  const parts: string[] = [];
  for (let k = 0; k <= steps; k += 1) {
    const u = k / steps;
    const v = speedAtSourcePos(id, sourcePosAtOutputFraction(id, u));
    const level = Math.log(v / RAMP_MIN_SPEED) / logRange;
    const x = u * w;
    const y = h - level * h;
    parts.push(`${k === 0 ? 'M' : 'L'}${x.toFixed(2)} ${y.toFixed(2)}`);
  }
  return parts.join(' ');
}
