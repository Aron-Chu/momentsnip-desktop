import { restoreSavedEdit } from '../features/quickEditor/editStore.js';
import { FORMATS } from '../features/quickEditor/formats.js';
import type { QuickEditorState } from '../features/quickEditor/model.js';
import { cook, plain, takeOf, type Asked, type Clip, type Recipe } from './takes.js';

/**
 * The switches of a picked version, saved with its edit. An edit saved without them opens in the
 * editor as it always has, and so does one whose recipe no longer makes the edit that was saved.
 */
type Made = { clip: number; take: string; off: readonly string[]; asked: readonly Asked[] };
type Kept = { v: 1; clips: Clip[]; made: Made[] };

/** Enough for every step Undo can bring back after a reload. */
const MOST = 10;
/** A picture stuck on the clip can be large. Past this the edit is saved without its switches. */
const MAX_CHARS = 256 * 1024;

export function packRecipes(recipes: readonly Recipe[]): Kept | undefined {
  const clips: Clip[] = [];
  const seen: string[] = [];
  const made = recipes.slice(0, MOST).map(({ clip, take, off, asked }): Made => {
    const as = JSON.stringify(clip);
    if (!seen.includes(as)) { seen.push(as); clips.push(clip); }
    return { clip: seen.indexOf(as), take: take.id, off, asked };
  });
  const kept: Kept = { v: 1, clips, made };
  if (!made.length) return undefined;
  // An edit changed by hand brings a clip of its own, so the older ones go first when they are too many.
  return JSON.stringify(kept).length <= MAX_CHARS ? kept : packRecipes(recipes.slice(0, made.length >> 1));
}

const isNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isStr = (x: unknown): x is string => typeof x === 'string';
const need = (ok: boolean): void => { if (!ok) throw new Error('not a recipe'); };

function readClip(saved: Clip): Clip {
  const { base, wall, sourceAspect, silences, loudest, steady, hasSound, prefs } = saved;
  // The clip goes through the same checks as a saved edit, because it is one.
  const checked = restoreSavedEdit({ key: '', savedAt: 0, state: base, wall: { ...wall, ticked: [] }, hadMusic: false }, base.sourceDuration);
  need(checked !== null && isNum(sourceAspect) && sourceAspect > 0 && (loudest === null || isNum(loudest)));
  need(silences.every((s) => isNum(s.start) && isNum(s.end) && s.start <= s.end));
  need((prefs.quiet === 'cut' || prefs.quiet === 'keep') && FORMATS.some((f) => f.id === prefs.layout));
  return {
    base: checked!.state, wall: checked!.wall, sourceAspect, silences: silences.map(({ start, end }) => ({ start, end })), loudest,
    ...(steady === true ? { steady } : {}), hasSound: hasSound === true, prefs: { even: prefs.even === true, quiet: prefs.quiet, layout: prefs.layout },
  };
}

/** The recipes that were saved, by the edit each one makes. One that can't be read is left out. */
export function openRecipes(saved: unknown): Map<string, Recipe> {
  const all = new Map<string, Recipe>();
  try {
    const { v, clips, made } = saved as Kept;
    need(v === 1 && Array.isArray(clips) && Array.isArray(made));
    const read = clips.map(readClip);
    for (const one of made.slice(0, MOST)) {
      const clip = read[one.clip];
      const take = clip && takeOf(clip, one.take);
      if (!take || !one.off.every(isStr) || !one.asked.every((a) => [a.id, a.text, a.title].every(isStr) && isNum(a.at))) continue;
      const recipe: Recipe = { clip, take, off: one.off, asked: one.asked };
      const { state }: { state: QuickEditorState } = cook(recipe);
      all.set(plain(state), recipe);
    }
  } catch { /* Whatever was read before the fault still works. */ }
  return all;
}
