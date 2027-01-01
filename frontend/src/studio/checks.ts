import { titleNote } from '../features/quickEditor/captionFonts.js';
import { deadAirLeft, safeZoneIssue } from '../features/quickEditor/deck.js';
import { WHO } from '../features/quickEditor/here.js';
import { boxWords, type PlacedBox } from '../features/quickEditor/formats.js';
import { getOutputDimensions, totalOutputDuration, type QuickEditorState, type SilenceRegion } from '../features/quickEditor/model.js';
import { secondsText, SITES } from './post.js';

export type FixId = 'boxes' | 'clear' | 'opening' | 'quiet' | 'loudness' | 'captions' | 'lines' | 'size' | 'trim' | 'music' | 'rate';
export type CheckRow = { id: string; as: 'ok' | 'warn' | 'note'; title: string; note: string; fix?: { id: FixId; label: string; /** The caption line or effect it is about. */ line?: string } };

export type CheckFacts = {
  state: QuickEditorState;
  /** Only for a saved MP4 that still matches this edit. */
  durationUs?: number;
  silences: SilenceRegion[];
  missing: readonly PlacedBox[];
  size: { w: number; h: number };
  /** How many frames a second the clip was recorded at, when the file says. */
  recorded?: number | null;
  hasSound: boolean;
  /** This browser can't make the file at all, in its own words. */
  blocked: string | null;
  /** A font the video is drawn in didn't load, and what to do; empty or absent when they all did. */
  font?: string;
  /** The names of stickers that can't be drawn here; empty or absent when they all can. */
  stickers?: readonly string[];
  /** Letters in the captions the picked font doesn't have, as a sentence; empty or absent when it has them all. */
  letters?: string;
  /** Letters in the headline and other titles that their font doesn't have. */
  titleLacks?: readonly string[];
};

/** Several things done, as one sentence: only the first keeps its capital. */
export const inOne = (done: string[]): string => done.map((d, i) => (i ? d.charAt(0).toLowerCase() + d.slice(1) : d)).join(', ');
const list = (names: string[]): string => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** Whether the file will have captions in the picture. */
export const isCaptioned = (state: QuickEditorState): boolean => state.captions.enabled && state.captions.lines.some((l) => l.text.trim());

/** Faster than this and most people can't finish the line. */
const FAST = 21;
const SMALL = 40;

/** How far the picture is stretched past its own pixels, for the part that fills the frame. */
export function enlarged(state: QuickEditorState, size: { w: number; h: number }): number {
  if (size.w < 2 || size.h < 2) return 1;
  const out = getOutputDimensions(state.aspect);
  if (state.layoutMode === 'blur_fit') return out.width / size.w;
  const rect = state.gameRect;
  const h = state.layoutMode.startsWith('stacked') ? out.height * (1 - state.camSplitRatio) : out.height;
  return Math.max(out.width / (rect.w * size.w), h / (rect.h * size.h)) || 1;
}

/** Everything worth a look before posting, worst first. Each row says what it is in plain words. */
export function runChecks({ state, durationUs, silences, missing, size, recorded, hasSound, blocked, font, stickers = [], letters, titleLacks = [] }: CheckFacts): CheckRow[] {
  const rows: CheckRow[] = [];
  const total = durationUs === undefined ? totalOutputDuration(state) : durationUs / 1_000_000;
  const lines = state.captions.lines.filter((l) => l.text.trim());

  if (blocked) rows.push({ id: 'blocked', as: 'warn', title: `${WHO} can’t make the video`, note: blocked });

  if (font) rows.push({ id: 'font', as: 'warn', title: 'The video can’t be saved yet', note: font, fix: { id: 'lines', label: 'Show me' } });

  if (stickers.length) rows.push({
    id: 'sticker', as: 'warn', title: 'The video can’t be saved yet',
    note: `${WHO} can’t show ${list(stickers.map((name) => `“${name}”`))}. Choose another picture or remove it, at the top of the page.`,
  });

  if (missing.length) rows.push({
    id: 'boxes', as: 'warn', title: `The ${boxWords(missing)} ${missing.length > 1 ? 'aren’t' : 'isn’t'} placed yet`,
    note: 'This layout may show the wrong part of the picture.', fix: { id: 'boxes', label: 'Place it' },
  });

  const issue = safeZoneIssue(state, 'off');
  rows.push(issue
    ? { id: 'covered', as: 'warn', title: `${issue.what} may be covered`, note: `It sits under an app’s ${issue.band}.`, fix: { id: 'clear', label: 'Move it in' } }
    : { id: 'covered', as: 'ok', title: 'Nothing is covered', note: 'Text and stickers clear the apps’ own buttons.' });

  const short = SITES.filter((s) => total < s.minSeconds);
  const long = SITES.filter((s) => total > s.maxSeconds);
  const clock = `${secondsText(total)} seconds long`;
  rows.push(short.length
    ? { id: 'length', as: 'warn', title: clock, note: `Too short for ${list(short.map((s) => s.name))}.` }
    : long.length
      ? { id: 'length', as: 'warn', title: clock, note: `Too long for ${list(long.map((s) => s.name))}. ${long.map((s) => s.lengthNote).join(' ')}`, fix: { id: 'trim', label: 'Shorten it' } }
      : durationUs === undefined
        ? { id: 'length', as: 'note', title: clock, note: 'Should fit Shorts, TikTok and Reels. Measured again when you save.' }
        : { id: 'length', as: 'ok', title: clock, note: 'Fits Shorts, TikTok and Reels.' });

  const air = deadAirLeft(state, silences);
  const opening = silences.find((s) => state.segments[0] && s.start <= state.segments[0].sourceStart + 0.05 && s.end - state.segments[0].sourceStart > 0.6);
  if (opening) rows.push({
    id: 'opening', as: 'warn', title: 'It opens on silence', note: `Nothing is heard for the first ${(opening.end - state.segments[0].sourceStart).toFixed(1)} s.`,
    fix: { id: 'opening', label: 'Cut to the sound' },
  });
  else if (air.seconds >= 1) rows.push({
    id: 'quiet', as: 'note', title: `${air.seconds.toFixed(1)} s of quiet left`, note: 'Fine if it’s on purpose.', fix: { id: 'quiet', label: 'Cut it' },
  });

  // Old edits can still hold the words a new caption used to start with.
  const unwritten = state.captions.enabled ? state.captions.lines.find((l) => !l.text.trim() || l.text.trim() === 'New line') : undefined;
  if (unwritten) rows.push({
    id: 'unwritten', as: 'warn', title: unwritten.text.trim() ? 'A caption still says “New line”' : 'A caption is empty',
    note: 'Write it, or remove it.', fix: { id: 'lines', label: 'Show me', line: unwritten.id },
  });
  if (!lines.length && unwritten) { /* Said above. */ }
  else if (!lines.length) rows.push({
    id: 'captions', as: 'note', title: 'No captions', note: 'Many people watch with the sound off.', fix: { id: 'lines', label: 'Add some' },
  });
  else if (!state.captions.enabled) rows.push({
    id: 'captions', as: 'note', title: 'Captions are off', note: `${lines.length} ${lines.length === 1 ? 'line is' : 'lines are'} ready to show.`, fix: { id: 'captions', label: 'Turn on' },
  });
  else {
    const fast = lines.filter((l) => l.end > l.start && l.text.length / (l.end - l.start) > FAST);
    if (state.captions.fontSize < SMALL) rows.push({
      id: 'captions', as: 'warn', title: 'The captions are small', note: 'They will be hard to read on a phone.', fix: { id: 'size', label: 'Make them bigger' },
    });
    else if (fast.length) rows.push({
      id: 'captions', as: 'warn', title: `${fast.length} ${fast.length === 1 ? 'caption goes' : 'captions go'} by too fast`,
      note: `The first is “${fast[0].text.slice(0, 40)}”.`, fix: { id: 'lines', label: 'Show me', line: fast[0].id },
    });
    else rows.push({ id: 'captions', as: 'ok', title: 'Captions are readable', note: `${lines.length} ${lines.length === 1 ? 'line' : 'lines'}, on long enough to read.` });
    if (letters) rows.push({ id: 'letters', as: 'note', title: 'Some letters show in another font', note: letters, fix: { id: 'lines', label: 'Show me' } });
  }

  if (titleLacks.length) {
    const has = (text = '') => Boolean(titleNote(text, titleLacks));
    rows.push({
      id: 'titles', as: 'note', title: 'Some letters in your titles show in another font', note: titleNote(titleLacks.join(''), titleLacks),
      // The headline is beside the captions. An effect's words are with the effect.
      fix: { id: 'lines', label: 'Show me', line: has(state.hookHeadline) ? undefined : state.effects.find((e) => has(e.label))?.id },
    });
  }

  if (!hasSound && !state.audio.music && !state.audio.sfxCues.length) rows.push({ id: 'sound', as: 'note', title: 'No sound', note: 'The clip has none of its own.', fix: { id: 'music', label: 'Add music' } });
  else if (state.audio.normalize) rows.push({ id: 'sound', as: 'ok', title: 'Sound is evened out', note: 'It plays about as loud as other posts.' });
  else rows.push({ id: 'sound', as: 'note', title: 'Loudness is as recorded', note: 'It may play quieter or louder than other posts.', fix: { id: 'loudness', label: 'Even it out' } });

  // Under 45 there is nothing to keep: 30 already shows every picture, or nearly.
  if (recorded && recorded > 45 && state.fps < 60) rows.push({
    id: 'smooth', as: 'note', title: 'It will play at 30 frames a second',
    note: 'Your clip has 60. Keeping them looks smoother and takes longer to make.', fix: { id: 'rate', label: 'Keep 60' },
  });

  const times = enlarged(state, size);
  if (times > 1.6) {
    const out = getOutputDimensions(state.aspect);
    rows.push({ id: 'sharp', as: 'note', title: 'It will look a little soft', note: `The original is ${size.w} × ${size.h}. It is enlarged ${times.toFixed(1)} times to fill ${out.width} × ${out.height}.` });
  }
  // Among the notes, one with something to press comes first.
  const rank = (r: CheckRow) => (r.as === 'warn' ? 0 : r.as === 'ok' ? 3 : r.fix ? 1 : 2);
  return rows.sort((a, b) => rank(a) - rank(b));
}
