import type { CaptionWord } from './model';

/** The speech model hears 16,000 samples a second, 30 seconds at most in one go. */
const RATE = 16000;
const FRAME = RATE / 50;
/** Longest piece, and the earliest place in it that a piece may be cut. */
const LONGEST = 28 * 50;
const EARLIEST = 18 * 50;
/** A pause this long starts a new piece, so words after it are timed from where they are said. */
const PAUSE = 4 * 50;
/** Kept on both sides of the sound, so no word loses its first or last letter. */
const EDGE = 12;

export type SpeechPiece = { from: number; to: number };

/**
 * The parts of a clip worth listening to, as sample positions: silence left out, nothing longer than the model
 * hears at once, and long stretches cut where they are quietest. The pieces never overlap, so no word comes twice.
 */
export function speechPieces(audio: Float32Array): SpeechPiece[] {
  const loud: number[] = [];
  for (let at = 0; at < audio.length; at += FRAME) {
    const end = Math.min(audio.length, at + FRAME);
    let sum = 0;
    for (let i = at; i < end; i += 1) sum += audio[i] * audio[i];
    loud.push(Math.sqrt(sum / (end - at)));
  }
  const peak = [...loud].sort((a, b) => a - b)[Math.floor(loud.length * 0.95)] ?? 0;
  const quiet = Math.max(0.0005, peak * 0.02);

  const pieces: SpeechPiece[] = [];
  const add = (from: number, to: number) =>
    pieces.push({ from: Math.max(0, from) * FRAME, to: Math.min(audio.length, to * FRAME) });
  let start = -1;
  let last = -1;
  for (let i = 0; i < loud.length; i += 1) {
    if (loud[i] <= quiet) continue;
    if (start >= 0 && i - last > PAUSE) {
      add(start, last + 1 + EDGE);
      start = -1;
    }
    if (start < 0) start = Math.max(0, i - EDGE);
    last = i;
    if (i - start < LONGEST) continue;
    let cut = start + EARLIEST;
    let least = Infinity;
    for (let c = start + EARLIEST; c < i - 5; c += 1) {
      let sum = 0;
      for (let k = c - 5; k <= c + 5; k += 1) sum += loud[k];
      if (sum < least) {
        least = sum;
        cut = c;
      }
    }
    add(start, cut);
    start = cut;
  }
  if (start >= 0) add(start, last + 1 + EDGE);
  return pieces;
}

export type HeardWord = { text?: string; timestamp?: [number | null, number | null] };

/** Below this average log-probability a word is a guess. Tried on 25 Dec 2026: speech −0.71 and up, game sound −1.06 and down. */
const LEAST_SURE = -1;
/** The model puts each word about this long after it is said (median of 700 words with known times). */
const LATE = 0.1;

/**
 * The words of one piece, timed in the whole clip. Empty when the model was guessing: given sound with no speech
 * it still writes something, either with little certainty or as one phrase over and over with no length to its words.
 */
export function wordsHeard(heard: HeardWord[], sure: number, pieceStart: number): CaptionWord[] {
  const said = heard.filter((w) => /[\p{L}\p{N}]/u.test(w.text ?? ''));
  const length = (w: HeardWord) => (w.timestamp?.[1] ?? 0) - (w.timestamp?.[0] ?? 0);
  if (!said.length || !(sure >= LEAST_SURE) || said.filter((w) => length(w) <= 0).length * 2 > said.length) return [];
  return said.map((w, i) => {
    const text = (w.text ?? '').trim();
    let start = w.timestamp?.[0] ?? 0;
    // A word the model gave no length lasts until the next one, or for a short word's time.
    const end = length(w) > 0 ? (w.timestamp?.[1] ?? 0) : Math.max(start + 0.05, Math.min(start + 0.35, said[i + 1]?.timestamp?.[0] ?? Infinity));
    // The first word also gets all the sound before it, so it would show long before it is said.
    if (i === 0) start = Math.max(start, end - (0.35 + 0.07 * text.length));
    const at = (t: number) => Math.max(0, pieceStart + t - LATE);
    return { text, start: at(start), end: at(end) };
  });
}
