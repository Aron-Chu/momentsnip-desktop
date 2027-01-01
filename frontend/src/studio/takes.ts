import { cutQuietGaps, deadAirLeft } from '../features/quickEditor/deck.js';
import { applyFormat, focusCard, formatOfState, placedBoxes, type FormatId, type WallState } from '../features/quickEditor/formats.js';
import { fillsFrame, getOutputDimensions, keptSourceRanges, totalOutputDuration, type CaptionLine, type QuickEditorState, type SilenceRegion } from '../features/quickEditor/model.js';
import { visibleGameRect } from '../features/quickEditor/stageFrame.js';
import { inOne } from './checks.js';
import { keepAround, loudestNow, withLoudZoom, zoomOnLoudest } from './ready.js';
import { doWhatISay, type Act, type Said } from './say.js';

/**
 * The finished videos one clip can make, up to three. Each is a list of things done to it, and every one of them
 * can be switched off again: the edit is always made again from the clip nobody has touched.
 */
export type Clip = {
  /** The clip as it opened. */
  base: QuickEditorState;
  wall: WallState;
  sourceAspect: number;
  silences: SilenceRegion[];
  loudest: number | null;
  /** The sound stays at about one level, so no second of it stands out. */
  steady?: boolean;
  hasSound: boolean;
  /** What this person asked of new clips. */
  prefs: { even: boolean; quiet: 'keep' | 'cut'; layout: FormatId };
};

type Step = { state: QuickEditorState; title: string; done: string; note: string; /** What is true with it switched off. */ off: string };
export type Part = { id: string; icon: 'layout' | 'clock' | 'cut' | 'zoom' | 'cap' | 'sound'; /** Null when there is nothing here to do. */ run: (state: QuickEditorState) => Step | null; /** The video has this in it, whoever put it there. */ has: (state: QuickEditorState) => boolean; /** Takes it out of an edit that was changed by hand. Without this it can only be added to one. */ drop?: (state: QuickEditorState) => QuickEditorState };
export type Take = { id: 'tight' | 'big' | 'whole' | /** What somebody made by hand. */ 'own'; name: string; parts: Part[] };
export type Row = { id: string; icon: Part['icon'] | 'words'; title: string; done: string; note: string; on: boolean };
export type Asked = { id: string; text: string; title: string; at: number; /** Some of what was asked couldn’t be done. */ partly?: boolean; /** They said yes when asked if this was it. */ sure?: boolean };
export type Recipe = { clip: Clip; take: Take; off: readonly string[]; asked: readonly Asked[] };
export type Offer = Take & { recipe: Recipe; state: QuickEditorState; rows: Row[]; seconds: number; /** What it does and what that loses, in one line. */ line: string; /** Why this one comes first. */ why?: string };

/** “8.4 s”, then “1:12” from a minute up. */
export function long(seconds: number): string {
  if (seconds < 59.95) return `${seconds.toFixed(1)} s`;
  const all = Math.round(seconds);
  return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`;
}

/** How much of the picture a filled screen loses. “Crops 68% off the sides”, or null when it loses nothing worth saying. */
export function crops(state: QuickEditorState, sourceAspect: number): string | null {
  const shown = visibleGameRect(state, sourceAspect);
  if (!shown) return null;
  const [sides, ends] = [1 - shown.w, 1 - shown.h].map((part) => Math.round(part * 100));
  const said = [...(sides ? [`${sides}% off the sides`] : []), ...(ends ? [`${ends}% off the top and bottom`] : [])];
  return said.length ? `Crops ${said.join(' and ')}` : null;
}
/** What filling the screen would lose in this edit. */
const filled = (clip: Clip, state: QuickEditorState): string => crops(applyFormat(state, focusCard(clip.wall, 'gameplay'), 'gameplay'), clip.sourceAspect) ?? 'Nothing is cut off';

/** How much of the screen the whole picture takes up when none of it is cut off, in percent. */
const fills = (state: QuickEditorState, sourceAspect: number): number => {
  const { width, height } = getOutputDimensions(state.aspect);
  const frame = width / height;
  return Math.round(Math.min(sourceAspect / frame, frame / sourceAspect) * 100);
};

const layoutPart = (clip: Clip, id: 'gameplay' | 'blur' | 'cam_top'): Part => ({
  id: 'layout', icon: 'layout', has: (state) => formatOfState(state) === id,
  run: (state) => {
    const wall = focusCard(clip.wall, id);
    const words = {
      gameplay: ['Fill the screen', 'Filled the screen', filled(clip, state), 'The whole picture shows'],
      blur: ['Keep the whole picture', 'Kept the whole picture', 'Nothing is cut off', filled(clip, state)],
      cam_top: ['Put your camera on top', 'Put your camera on top', 'The rest of the picture goes under it', 'The whole picture shows'],
    }[id];
    return { state: applyFormat(state, wall, id), title: words[0], done: words[1], note: words[2], off: words[3] };
  },
});

const quietPart = (clip: Clip): Part => ({
  id: 'quiet', icon: 'cut', has: (state) => deadAirLeft(state, clip.silences).seconds < 0.3,
  run: (state) => {
    const { gaps, seconds } = deadAirLeft(state, clip.silences);
    const total = totalOutputDuration(state);
    // What is left still has to be a video.
    if (seconds < 0.3 || total - seconds < 2 || seconds > total * 0.8) return null;
    const next = cutQuietGaps(state, clip.silences);
    const words = `Cut ${(total - totalOutputDuration(next)).toFixed(1)} s of quiet`;
    return { state: next, title: words, done: words, note: gaps === 1 ? 'From one gap' : `From ${gaps} gaps`, off: 'The quiet stays in' };
  },
});

/** The moment needs what led up to it and what came of it, so it is never shorter than this. */
const LEAST = 6;
/** How much of what is left without the quiet the moment gets, or null when that is short enough to be all moment. */
const momentLength = (total: number): number | null => (total > 14 ? 10 : total > LEAST + 2.4 ? Math.max(LEAST, total * 0.6) : null);

const keepPart = (clip: Clip, seconds: number): Part => {
  const keep = (state: QuickEditorState) => keepAround(state, clip.loudest, seconds, clip.silences, LEAST);
  return {
    id: 'keep', icon: 'clock', has: (state) => keep(state) === state,
    run: (state) => {
      const next = keep(state);
      if (next === state) return null;
      return {
        state: next, title: 'Keep the part around the loudest moment', done: 'Kept the part around the loudest moment',
        note: `Leaves out the other ${long(totalOutputDuration(state) - totalOutputDuration(next))}`, off: 'The whole clip is in',
      };
    },
  };
};

const zoomPart = (clip: Clip): Part => ({
  id: 'zoom', icon: 'zoom', has: (state) => Boolean(zoomOnLoudest(state, clip.loudest)),
  run: (state) => {
    const next = withLoudZoom(state, clip.loudest, true);
    if (next === state) return null;
    return { state: next, title: 'Zoom in on the loudest moment', done: 'Zoomed in on the loudest moment', note: `${long(loudestNow(next, clip.loudest) ?? 0)} in`, off: 'It doesn’t zoom' };
  },
});

const captionPart: Part = {
  id: 'captions', icon: 'cap', has: (state) => state.captions.enabled,
  run: (state) => {
    const lines = state.captions.lines.filter((l) => l.text.trim()).length;
    return lines ? { state: { ...state, captions: { ...state.captions, enabled: true } }, title: 'Show the captions', done: 'Added captions', note: `${lines} ${lines === 1 ? 'line' : 'lines'}`, off: 'They’re hidden' } : null;
  },
};

const evenPart: Part = {
  id: 'even', icon: 'sound', has: (state) => state.audio.normalize,
  run: (state) => ({ state: { ...state, audio: { ...state.audio, normalize: true } }, title: 'Even out the loudness', done: 'Evened out the loudness', note: 'So it isn’t quieter than other posts', off: 'The sound stays as it was recorded' }),
};

/** Every part off: the shape is right, and that is all. */
const bare = ({ clip, take }: Recipe): QuickEditorState => {
  const state = {
    ...clip.base, captions: { ...clip.base.captions, enabled: false },
    audio: { ...clip.base.audio, normalize: take.parts.some((p) => p.id === 'even') ? false : clip.base.audio.normalize },
  };
  if (!take.parts.some((p) => p.id === 'layout')) return state;
  const id = take.id === 'whole' ? 'gameplay' : 'blur';
  return applyFormat(state, focusCard(clip.wall, id), id);
};

/** What somebody typed, as the name of a switch. */
const quoted = (text: string): string => { const t = text.length > 60 ? `${text.slice(0, 58).trimEnd()}…` : text; return t.charAt(0).toUpperCase() + t.slice(1); };
const alsoIn = (name: string): string => `“${name}” does this too`;

/** The parts that can change this video. Where the big moment lies clear of the quiet, cutting the quiet would be a switch that does nothing. */
function inPlay({ take, off }: Recipe, start: QuickEditorState): Part[] {
  const [quiet, keep] = ['quiet', 'keep'].map((id) => take.parts.find((p) => p.id === id));
  if (!quiet || !keep || off.includes('keep')) return take.parts;
  const [cut, uncut] = [quiet.run(start)?.state ?? start, start].map((state) => keptSourceRanges((keep.run(state)?.state ?? state).segments));
  const alike = cut.length === uncut.length && cut.every((r, i) => Math.abs(r.start - uncut[i].start) < 0.05 && Math.abs(r.end - uncut[i].end) < 0.05);
  return alike ? take.parts.filter((p) => p !== quiet) : take.parts;
}

/** What can still be switched in an edit that was changed by hand. */
function ownTake(clip: Clip): Take {
  const format = formatOfState(clip.base);
  const other = format === 'blur' ? 'gameplay' : 'blur';
  return { id: 'own', name: 'Your edit', parts: [
    ...(format === 'gameplay' || format === 'blur' ? [{ ...layoutPart(clip, format), drop: (s: QuickEditorState) => applyFormat(s, focusCard(clip.wall, other), other) }] : []),
    quietPart(clip),
    ...(clip.steady && !zoomPart(clip).has(clip.base) ? [] : [{ ...zoomPart(clip), drop: (s: QuickEditorState) => withLoudZoom(s, clip.loudest, false) }]),
    { ...captionPart, drop: (s) => ({ ...s, captions: { ...s.captions, enabled: false } }) },
    ...(clip.hasSound ? [{ ...evenPart, drop: (s: QuickEditorState) => ({ ...s, audio: { ...s.audio, normalize: false } }) }] : []),
  ] };
}
/** The switches as they were before anybody touched one. An edit of somebody's own starts with what they left out switched off. */
export const untouchedOff = ({ clip, take }: Recipe): string[] => (take.id === 'own' ? take.parts.filter((p) => !p.has(clip.base)).map((p) => p.id) : []);
/** An edit that was changed by hand, as something the simple view can show. It makes exactly that edit until a switch is pressed. */
export function ownRecipe(state: QuickEditorState, from: Clip): Recipe {
  const clip = { ...from, base: state };
  const recipe: Recipe = { clip, take: ownTake(clip), off: [], asked: [] };
  return { ...recipe, off: untouchedOff(recipe) };
}

/** One part of an edit that was changed by hand. What is in it already stays as it was left, and is only taken out. */
function ownStep(part: Part, state: QuickEditorState, on: boolean): Step | null {
  const step = part.run(part.drop?.(state) ?? state);
  if (!step) return null;
  if (!on) return { ...step, state: part.has(state) && part.drop ? part.drop(state) : state };
  return part.has(state) ? { ...step, state } : part.run(state);
}

/** Makes the edit a recipe describes, from the clip as it opened, and says what each part does in it. */
export function cook(recipe: Recipe): { state: QuickEditorState; rows: Row[] } {
  const { clip, take, off, asked } = recipe;
  const own = take.id === 'own';
  let state = own ? clip.base : bare(recipe);
  const rows: Row[] = [];
  for (const part of inPlay(recipe, state)) {
    const { id, icon, run } = part;
    const on = !off.includes(id);
    const step = own ? ownStep(part, state, on) : run(state);
    if (!step) continue;
    if (on || own) state = step.state;
    rows.push({ id, icon, title: step.title, done: step.done, note: on ? step.note : step.off, on });
  }
  // A switch that is off can still have its thing done, by something asked for after it. Then it says so.
  const waiting = take.parts.filter((p) => rows.some((r) => r.id === p.id && !r.on) && !p.has(state));
  for (const { id, text, title, at, partly, sure } of asked) {
    const on = !off.includes(id);
    // Quoting all of it would look as if all of it was done.
    const name = partly ? title : quoted(text);
    let note = partly || name === title ? 'You asked for this' : title;
    if (on) {
      const said = doWhatISay(text, state, clip.wall, clip.sourceAspect, clip, at, sure);
      if (said.done.length) state = said.state;
      else note = said.missed[0] ?? note;
      for (const part of waiting) {
        const row = rows.find((r) => r.id === part.id)!;
        if (row.note !== alsoIn(name) && part.has(state)) row.note = alsoIn(name);
      }
    }
    rows.push({ id, icon: 'words', title: name, done: title, note, on });
  }
  return { state, rows };
}

const tidy = (value: unknown): unknown => (value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'id' && key !== 'selectedSegmentId').sort(([a], [b]) => (a < b ? -1 : 1))) : value);
/** An edit without what doesn't change the video: what its pieces are called, and which one is selected. */
export const plain = (state: QuickEditorState): string => JSON.stringify(state, (_, value) => tidy(value));
/** Two edits that come out the same, whatever their pieces are called. */
export const same = (a: QuickEditorState, b: QuickEditorState): boolean => plain(a) === plain(b);

/** The same recipe for a clip that now has these captions, and they show. */
export const withLines = (recipe: Recipe, lines: CaptionLine[]): Recipe => ({
  ...recipe, off: recipe.off.filter((id) => id !== 'captions'),
  clip: { ...recipe.clip, base: { ...recipe.clip.base, captions: { ...recipe.clip.base.captions, lines } } },
});

/** Another switch flipped. */
export const flip = (recipe: Recipe, id: string, on: boolean): Recipe => ({ ...recipe, off: on ? recipe.off.filter((x) => x !== id) : [...recipe.off, id] });

/** Something said about the result. It becomes a switch of its own, unless one that is already there does the same. */
export function ask(recipe: Recipe, text: string, at: number, sure = false): { recipe: Recipe; done: string[]; missed: string[]; act?: Act } & Pick<Said, 'unsure' | 'ways' | 'waits' | 'marks'> {
  const { state } = cook(recipe);
  const said = doWhatISay(text, state, recipe.clip.wall, recipe.clip.sourceAspect, recipe.clip, at, sure);
  const then = { ...(said.act ? { act: said.act } : {}), ...(said.unsure ? { unsure: said.unsure } : {}), ...(said.ways ? { ways: said.ways } : {}), ...(said.waits ? { waits: said.waits } : {}), ...(said.marks ? { marks: said.marks } : {}) };
  if (!said.done.length || same(state, said.state)) return { recipe, done: [], missed: said.missed.length || said.act ? said.missed : ['That’s how it is already.'], ...then };
  const answer = { done: said.done, missed: said.missed, ...then };
  for (const { id } of [...recipe.take.parts, ...recipe.asked]) {
    const flipped = flip(recipe, id, recipe.off.includes(id));
    if (same(cook(flipped).state, said.state)) return { recipe: flipped, ...answer };
  }
  const n = recipe.asked.reduce((most, a) => Math.max(most, Number(a.id.slice(4))), 0) + 1;
  const add = (asked: readonly Asked[], words: string, done: string[]): Recipe => ({ ...recipe, asked: [...asked, { id: `ask-${n}`, text: words.trim().replace(/[.!]+$/, ''), title: inOne(done), at, ...(said.missed.length ? { partly: true } : {}), ...(sure ? { sure } : {}) }] });
  let next = add(recipe.asked, text, said.done);
  if (said.meant) {
    // “No, the last 3 instead” is that request in place of the one before it, so each switch still says what it does.
    const last = said.meant.instead ? recipe.asked.filter((a) => !recipe.off.includes(a.id)).pop() : undefined;
    const whole = add(recipe.asked.filter((a) => a !== last), said.meant.text, said.done.filter((d) => d !== 'Took back the last change'));
    if (same(cook(whole).state, said.state)) next = whole;
  }
  // A switch that no longer changes anything was overruled, so it goes off.
  for (const part of recipe.take.parts.filter(({ id, has }) => !has(said.state) && cook(next).rows.some((row) => row.id === id && row.on))) {
    const without = flip(next, part.id, false);
    if (same(cook(without).state, said.state)) next = without;
  }
  return { recipe: next, ...answer };
}

const IDEAS = ['Make it shorter', 'Zoom on the loudest moment', 'Warm look', 'Old film', 'Keep the whole picture'];
/** Things to say that would change this video. */
export const ideas = (recipe: Recipe, at: number): string[] => IDEAS.filter((text) => {
  if ((recipe.clip.loudest === null || recipe.clip.steady) && /loudest/.test(text)) return false;
  const answer = ask(recipe, text, at);
  // One that only presses a switch beside it is there already.
  return answer.done.length && answer.recipe.asked !== recipe.asked;
}).slice(0, 3);

/** Everything that could be made from this clip, worth showing or not. */
function takesOf(clip: Clip): Take[] {
  const { width, height } = getOutputDimensions(clip.base.aspect);
  const fits = fillsFrame(clip.sourceAspect * 1000, 1000, clip.base.aspect);
  const camera = placedBoxes(clip.base, clip.wall).camera !== null && height >= width;
  const quiet = quietPart(clip).run(clip.base);
  const ends = [captionPart, ...(clip.prefs.even && clip.hasSound ? [evenPart] : [])];
  const fill = fits ? [] : [layoutPart(clip, 'gameplay')];
  // The quiet goes first, so the moment is as long as it looks.
  const moment = momentLength(totalOutputDuration(quiet?.state ?? clip.base));
  return [
    { id: 'tight', name: quiet ? 'No pauses' : 'Full screen', parts: [...fill, quietPart(clip), ...ends] },
    ...(clip.loudest === null ? [] : [{
      id: 'big' as const, name: 'Big moment',
      parts: [...(camera ? [layoutPart(clip, 'cam_top')] : fill), quietPart(clip), ...(moment ? [keepPart(clip, moment)] : []), zoomPart(clip), ...ends],
    }]),
    { id: 'whole', name: fits ? 'As it is' : 'Whole picture', parts: [...(fits ? [] : [layoutPart(clip, 'blur')]), ...ends] },
  ];
}

/** One of them by its name in a saved project, or null when this clip has no such version. */
export const takeOf = (clip: Clip, id: string): Take | null => (id === 'own' ? ownTake(clip) : takesOf(clip).find((t) => t.id === id) ?? null);

/** What a version does and what that loses, the loss as plainly as the gain. */
function lineOf(clip: Clip, { id, parts }: Take, state: QuickEditorState, rows: readonly Row[]): string {
  const lost = totalOutputDuration(clip.base) - totalOutputDuration(state);
  const layout = parts.some((p) => p.id === 'layout');
  const crop = layout ? crops(state, clip.sourceAspect) : null;
  const camera = formatOfState(state) === 'cam_top' && parts.some((p) => p.id === 'layout') ? ['Puts your camera on top'] : [];
  const all = id === 'whole' ? [layout ? 'Cuts nothing off' : 'Cuts nothing', ...(layout ? [`The picture fills ${fills(state, clip.sourceAspect)}% of the screen`] : [])]
    : id === 'big' ? [rows.some((r) => r.id === 'keep') ? 'Keeps the loudest moment and what’s around it' : 'Zooms in on the loudest moment', ...(lost > 0.25 ? [`Leaves out ${long(lost)}`] : [])]
      : [lost > 0.25 ? `Cuts ${long(lost)} of quiet` : 'Fills the screen'];
  return [...all, ...camera, ...(crop ? [crop] : [])].map((said) => `${said}.`).join(' ');
}

/** How much of the clip both of them have in them, against the longer one. */
function shared(a: QuickEditorState, b: QuickEditorState): number {
  const [one, two] = [a, b].map((s) => keptSourceRanges(s.segments));
  const long = (all: ReadonlyArray<{ start: number; end: number }>) => all.reduce((sum, r) => sum + r.end - r.start, 0);
  const both = one.reduce((sum, r) => sum + two.reduce((more, q) => more + Math.max(0, Math.min(r.end, q.end) - Math.max(r.start, q.start)), 0), 0);
  return both / Math.max(0.01, long(one), long(two));
}
/** Too much the same to be a choice: one shape, about one length, and nearly all of the same footage. */
const alike = (a: Offer, b: Offer): boolean => formatOfState(a.state) === formatOfState(b.state)
  && Math.abs(a.seconds - b.seconds) <= Math.max(1, Math.max(a.seconds, b.seconds) * 0.1) && shared(a.state, b.state) >= 0.9;

/** The finished videos worth showing for this clip, the best guess first. There may be fewer than three. */
export function makeTakes(clip: Clip): Offer[] {
  const total = totalOutputDuration(clip.base);
  const fits = fillsFrame(clip.sourceAspect * 1000, 1000, clip.base.aspect);
  const quiet = quietPart(clip).run(clip.base) ? deadAirLeft(clip.base, clip.silences).seconds : 0;
  const moment = clip.loudest !== null && !clip.steady;
  const offers = takesOf(clip).filter((take) => take.id !== 'big' || moment).map((take): Offer => {
    const recipe: Recipe = { clip, take, off: [], asked: [] };
    const made = cook(recipe);
    return { ...take, ...made, recipe, seconds: totalOutputDuration(made.state), line: lineOf(clip, take, made.state, made.rows) };
  });
  // Of two that are alike, the one that changes least stays.
  const differ: Offer[] = [];
  for (const id of ['whole', 'tight', 'big']) {
    const offer = offers.find((o) => o.id === id);
    if (offer && !differ.some((o) => alike(o, offer))) differ.push(offer);
  }
  const shown = offers.filter((o) => differ.includes(o));
  const picks: Array<[Take['id'], string]> = [
    ...(quiet && (clip.prefs.quiet === 'cut' || quiet >= total / 10) ? [['tight', `${long(quiet)} of your clip is quiet`] as [Take['id'], string]] : []),
    ...(total > 20 && moment ? [['big', `the loudest moment is at ${long(clip.loudest!)}`] as [Take['id'], string]] : []),
    ...(clip.prefs.layout === 'gameplay' && !fits ? [['tight', 'you like the screen filled'] as [Take['id'], string]] : []),
    ['whole', fits ? 'it’s already the right shape' : 'nothing is cut off'],
  ];
  for (const [id, because] of picks) {
    const best = shown.find((o) => o.id === id);
    if (best) return [{ ...best, why: `My pick, because ${because}` }, ...shown.filter((o) => o !== best)];
  }
  return shown;
}
