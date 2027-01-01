/**
 * Every sound Tiltup can add. All of them are generated in code when they play, so there is no
 * recording to license. The first five are the original ones and keep their own code in audioEngine.ts;
 * the rest are layers of tones and filtered noise described here.
 */
export type SoundGroup = 'Hits' | 'Moves' | 'Cues' | 'Moods';
type SoundRow = readonly [id: string, label: string, group: SoundGroup, seconds: number];

export const SOUND_ROWS = [
  ['bass_boom', 'Bass boom', 'Hits', 0.48],
  ['whoosh', 'Whoosh', 'Moves', 0.36],
  ['pop', 'Pop', 'Cues', 0.09],
  ['riser', 'Riser', 'Moods', 0.74],
  ['glitch', 'Glitch', 'Moves', 0.17],
  ['thud', 'Thud', 'Hits', 0.32],
  ['clap', 'Clap', 'Hits', 0.22],
  ['metal', 'Metal hit', 'Hits', 0.9],
  ['sub_drop', 'Sub drop', 'Hits', 1.1],
  ['drum_roll', 'Drum roll', 'Hits', 1.5],
  ['swipe', 'Swipe', 'Moves', 0.2],
  ['rewind', 'Rewind', 'Moves', 0.6],
  ['boing', 'Boing', 'Moves', 0.5],
  ['laser', 'Laser', 'Moves', 0.3],
  ['shutter', 'Camera shutter', 'Moves', 0.16],
  ['tick', 'Tick', 'Cues', 0.05],
  ['ding', 'Ding', 'Cues', 0.9],
  ['chime', 'Chime', 'Cues', 1.2],
  ['level_up', 'Level up', 'Cues', 0.6],
  ['wrong', 'Wrong answer', 'Cues', 0.5],
  ['type', 'Key tap', 'Cues', 0.04],
  ['sparkle', 'Sparkle', 'Moods', 0.8],
  ['heartbeat', 'Heartbeat', 'Moods', 0.5],
  ['static', 'Static', 'Moods', 0.5],
  ['womp', 'Sad trombone', 'Moods', 1.4],
  ['tension', 'Tension', 'Moods', 2],
] as const satisfies readonly SoundRow[];
export type SfxKind = (typeof SOUND_ROWS)[number][0];
export const SOUND_IDS: readonly SfxKind[] = SOUND_ROWS.map((r) => r[0]);
export const soundSeconds = (kind: SfxKind): number => SOUND_ROWS.find((r) => r[0] === kind)?.[3] ?? 0.1;

/** [seconds from the start of the layer, frequency]; the pitch glides between points. */
type Glide = ReadonlyArray<readonly [number, number]>;
type Layer = {
  /** A wave shape, or 'noise' through a band filter that follows the glide. */
  wave: OscillatorType | 'noise';
  glide: Glide;
  gain: number;
  /** When it starts, how long it takes to peak and how long it lasts. */
  at?: number; attack?: number; length: number;
  q?: number;
};
const tone = (f: number, at: number, length: number, gain: number, wave: OscillatorType = 'sine'): Layer =>
  ({ wave, glide: [[0, f]], at, length, gain, attack: 0.004 });

const LAYERS: Partial<Record<SfxKind, readonly Layer[]>> = {
  thud: [{ wave: 'sine', glide: [[0, 110], [0.2, 42]], length: 0.3, gain: 0.8 }, { wave: 'noise', glide: [[0, 320]], q: 0.8, length: 0.06, gain: 0.35 }],
  clap: [0, 0.012, 0.026].map((at) => ({ wave: 'noise' as const, glide: [[0, 1500]] as Glide, q: 1.1, at, length: at ? 0.18 : 0.02, gain: 0.5 })),
  metal: [tone(523, 0, 0.8, 0.2, 'square'), tone(787, 0, 0.6, 0.16, 'square'), tone(1240, 0, 0.4, 0.12), { wave: 'noise', glide: [[0, 4200]], q: 2, length: 0.08, gain: 0.3 }],
  sub_drop: [{ wave: 'sine', glide: [[0, 120], [1, 28]], length: 1.1, gain: 0.8, attack: 0.02 }],
  drum_roll: Array.from({ length: 26 }, (_, i) => ({ wave: 'noise' as const, glide: [[0, 900]] as Glide, q: 0.7, at: i * 0.055, length: 0.05, gain: 0.12 + (i / 26) * 0.3 })),
  swipe: [{ wave: 'noise', glide: [[0, 900], [0.18, 5200]], q: 1.4, length: 0.2, gain: 0.4, attack: 0.08 }],
  rewind: [{ wave: 'sawtooth', glide: [[0, 300], [0.3, 1500], [0.58, 500]], length: 0.6, gain: 0.12, attack: 0.03 }, { wave: 'noise', glide: [[0, 2600], [0.6, 900]], q: 3, length: 0.6, gain: 0.3, attack: 0.03 }],
  boing: [{ wave: 'triangle', glide: [[0, 180], [0.08, 420], [0.18, 230], [0.28, 380], [0.4, 260]], length: 0.5, gain: 0.45 }],
  laser: [{ wave: 'sawtooth', glide: [[0, 1800], [0.28, 140]], length: 0.3, gain: 0.25 }],
  shutter: [{ wave: 'noise', glide: [[0, 3200]], q: 1, length: 0.035, gain: 0.55 }, { wave: 'noise', glide: [[0, 2200]], q: 1, at: 0.09, length: 0.06, gain: 0.5 }],
  tick: [{ wave: 'square', glide: [[0, 1900]], length: 0.04, gain: 0.25 }],
  ding: [tone(1318, 0, 0.9, 0.35), tone(2637, 0, 0.5, 0.12)],
  chime: [tone(784, 0, 1, 0.25), tone(988, 0.1, 1, 0.25), tone(1175, 0.2, 1, 0.25)],
  level_up: [523, 659, 784, 1047].map((f, i) => tone(f, i * 0.09, i === 3 ? 0.32 : 0.12, 0.2, 'square')),
  wrong: [{ wave: 'sawtooth', glide: [[0, 155]], length: 0.2, gain: 0.25 }, { wave: 'sawtooth', glide: [[0, 116]], at: 0.22, length: 0.28, gain: 0.25 }],
  type: [{ wave: 'noise', glide: [[0, 2800]], q: 1.5, length: 0.03, gain: 0.45 }],
  sparkle: [2093, 2637, 3136, 2794, 3951].map((f, i) => tone(f, i * 0.09, 0.4, 0.14)),
  heartbeat: [0, 0.22].map((at) => ({ wave: 'sine' as const, glide: [[0, 72], [0.12, 44]] as Glide, at, length: 0.2, gain: at ? 0.6 : 0.85 })),
  static: [{ wave: 'noise', glide: [[0, 3000]], q: 0.4, length: 0.5, gain: 0.3, attack: 0.02 }],
  womp: [[0, 233], [0.3, 220], [0.6, 208], [0.9, 185]].map(([at, f], i) => ({ wave: 'sawtooth' as const, glide: [[0, f], [0.45, f * 0.94]] as Glide, at, length: i === 3 ? 0.5 : 0.28, gain: 0.2, attack: 0.03 })),
  tension: [{ wave: 'sawtooth', glide: [[0, 73], [2, 78]], length: 2, gain: 0.14, attack: 1.4 }, { wave: 'sine', glide: [[0, 146], [2, 165]], length: 2, gain: 0.25, attack: 1.6 }],
};

/** Plays one of the layered sounds. False when `kind` has its own code elsewhere. */
export function scheduleLayers(
  ctx: BaseAudioContext, out: AudioNode, kind: SfxKind, t: number, volume: number,
  noise: (ctx: BaseAudioContext, seconds: number) => AudioBuffer,
): boolean {
  const layers = LAYERS[kind];
  if (!layers) return false;
  for (const layer of layers) {
    const from = t + (layer.at ?? 0);
    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.0001, from);
    gain.gain.linearRampToValueAtTime(layer.gain * volume, from + Math.min(layer.attack ?? 0.006, layer.length * 0.9));
    gain.gain.exponentialRampToValueAtTime(0.0001, from + layer.length);
    gain.connect(out);
    let pitch: AudioParam;
    let source: AudioScheduledSourceNode;
    if (layer.wave === 'noise') {
      const node = ctx.createBufferSource();
      node.buffer = noise(ctx, layer.length);
      const band = ctx.createBiquadFilter();
      band.type = 'bandpass';
      band.Q.value = layer.q ?? 1;
      node.connect(band);
      band.connect(gain);
      pitch = band.frequency;
      source = node;
    } else {
      const node = ctx.createOscillator();
      node.type = layer.wave;
      node.connect(gain);
      pitch = node.frequency;
      source = node;
    }
    layer.glide.forEach(([at, f], i) => (i ? pitch.exponentialRampToValueAtTime(f, from + at) : pitch.setValueAtTime(f, from)));
    source.start(from);
    source.stop(from + layer.length + 0.02);
  }
  return true;
}
/** Kinds described by layers, for the test that none is silent. */
export const LAYERED: readonly string[] = Object.keys(LAYERS);
