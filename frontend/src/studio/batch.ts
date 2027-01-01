import { cutQuietGaps, deadAirLeft, zapNeedsConfirm } from '../features/quickEditor/deck.js';
import { applyFormat, boxesToPlace, formatOfState, syncWallToState, type WallState } from '../features/quickEditor/formats.js';
import { totalOutputDuration, type OutputAspect, type QuickEditorState, type SilenceRegion } from '../features/quickEditor/model.js';
import { runChecks, type CheckRow } from './checks.js';
import { plain } from './takes.js';

/** The rules for many clips at once. Nothing here reads a file or writes one. */

export type Edit = { state: QuickEditorState; wall: WallState };
/** What was heard in a clip, kept beside its edit so it doesn't have to be read again. */
export type Facts = { silences: SilenceRegion[]; hasSound: boolean };
/** A file made from an edit, and exactly which version of that edit it was. */
export type Made = { print: string; name: string; at: number };

/** The same for two edits that come out as the same video, and different otherwise. */
export function printOf(state: QuickEditorState): string {
  const text = plain(state);
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return `${(a >>> 0).toString(16)}${(b >>> 0).toString(16)}-${text.length}`;
}

/** What to look at before this clip is saved. Empty when nothing would get in the way. */
export function needsOf({ state, wall }: Edit, size: { w: number; h: number }, facts: Facts | undefined, hadMusic = false): CheckRow[] {
  const rows = runChecks({
    state, silences: facts?.silences ?? [], missing: boxesToPlace(state, wall), size, hasSound: facts?.hasSound ?? true, blocked: null,
  }).filter((r) => r.as === 'warn');
  if (hadMusic && !state.audio.music) rows.push({
    id: 'music', as: 'warn', title: 'Its music isn’t here', note: 'Music isn’t kept with an edit, so it would be saved without it.', fix: { id: 'music', label: 'Add it again' },
  });
  return rows;
}

/* ---------- Where each clip stands ---------- */

export type Status = 'missing' | 'look' | 'ready' | 'saved';
export type Standing = { found: boolean; needs: readonly CheckRow[]; print: string; /** The version the person said is fine as it is. */ okd?: string; made?: readonly Made[] };

/** A file counts only for the version it was made from, so any change makes a clip savable again. */
export function statusOf({ found, needs, print, okd, made = [] }: Standing): Status {
  if (made.some((m) => m.print === print)) return 'saved';
  if (!found) return 'missing';
  return needs.length && okd !== print ? 'look' : 'ready';
}
export const changedSince = (s: Standing): boolean => Boolean(s.made?.length) && statusOf(s) !== 'saved';

export type Tally = Record<Status, number> & { all: number };
export function tally(all: readonly Status[]): Tally {
  const count: Tally = { all: all.length, missing: 0, look: 0, ready: 0, saved: 0 };
  for (const s of all) count[s] += 1;
  return count;
}
export const clips = (n: number): string => `${n} ${n === 1 ? 'clip' : 'clips'}`;
export function tallyWords(t: Tally, chosen: boolean): string {
  return [
    chosen ? `${t.all} selected` : '', t.ready ? `${t.ready} ready` : '', t.look ? `${t.look} ${t.look === 1 ? 'needs' : 'need'} a look` : '',
    t.missing ? `${t.missing} missing` : '', t.saved ? `${t.saved} saved` : '',
  ].filter(Boolean).join(', ');
}

/* ---------- One change for many clips ---------- */

export type Travels = { framing: boolean; captions: boolean };
export type Change =
  | { kind: 'look'; from: Edit; travels: Travels }
  | { kind: 'shape'; aspect: OutputAspect }
  | { kind: 'color'; look: QuickEditorState['colorLook'] }
  | { kind: 'quiet' };

/** The shape and the layout, or how captions look. Never words, times, sound, or anything placed by hand. */
export function copyLook(from: Edit, to: Edit, travels: Travels): Edit {
  let { state, wall } = to;
  if (travels.framing) {
    const format = formatOfState(from.state);
    state = { ...state, aspect: from.state.aspect };
    if (format) {
      const theirs = syncWallToState(from.wall, from.state).sizes[format];
      if (theirs !== undefined) wall = { ...wall, sizes: { ...wall.sizes, [format]: theirs } };
      state = applyFormat(state, wall, format);
      wall = syncWallToState(wall, state);
    }
  }
  if (travels.captions) {
    const { style, font, fontSize, highlightColor } = from.state.captions;
    state = { ...state, captions: { ...state.captions, style, font, fontSize, highlightColor } };
  }
  return { state, wall };
}

/** The clip after the change, or why it stays as it is. */
export function changed(to: Edit, change: Change, facts: Facts | undefined, approved: boolean): Edit | 'same' | 'approved' | 'long' | 'unheard' {
  if (approved && change.kind === 'look') return 'approved';
  let next = to;
  if (change.kind === 'look') next = copyLook(change.from, to, change.travels);
  if (change.kind === 'shape') next = { ...to, state: { ...to.state, aspect: change.aspect } };
  if (change.kind === 'color') next = { ...to, state: { ...to.state, colorLook: change.look } };
  if (change.kind === 'quiet') {
    if (!facts) return 'unheard';
    const air = deadAirLeft(to.state, facts.silences).seconds;
    if (air < 0.1) return 'same';
    // The same limit as one clip has: over a third is a choice for someone who has looked.
    if (zapNeedsConfirm(air, totalOutputDuration(to.state))) return 'long';
    next = { ...to, state: cutQuietGaps(to.state, facts.silences) };
  }
  return plain(next.state) === plain(to.state) ? 'same' : next;
}

export type Outcome = { did: number; same: number; approved: number; long: number; unheard: number; gone: number; /** Still to be shown where the camera is. */ camera: number };
export const nothing = (): Outcome => ({ did: 0, same: 0, approved: 0, long: 0, unheard: 0, gone: 0, camera: 0 });
/** Why a clip stayed as it is: when none of them changed, and beside the ones that did. */
const ALIKE: Partial<Record<Change['kind'], [(n: number) => string, (n: number) => string]>> = {
  quiet: [(n) => `There is no quiet to cut in ${n === 1 ? 'it' : 'them'}.`, (n) => `${n} had none to cut.`],
  look: [() => 'What you ticked matches already. Color isn’t copied.', (n) => `${n} matched already.`],
};
const alike: [(n: number) => string, (n: number) => string] = [(n) => `${n === 1 ? 'It is' : 'They are'} like that already.`, (n) => `${n} ${n === 1 ? 'was' : 'were'} like that already.`];
export function outcomeWords(what: string, o: Outcome, kind?: Change['kind']): string {
  const are = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  return [
    // Alone, it is plain which clip is meant.
    !o.did ? 'Nothing was changed.' : o.did === 1 && !(o.approved + o.long + o.unheard + o.gone + o.same) ? `${what}.` : `${what} on ${clips(o.did)}.`,
    o.camera ? `${are(o.camera, 'needs', 'need')} you to show where the camera is.` : '',
    o.approved ? `${are(o.approved, 'clip you marked as fine was', 'clips you marked as fine were')} left alone.` : '',
    o.long ? `${are(o.long, 'is', 'are')} over a third quiet, so nothing was cut there.` : '',
    o.unheard ? `${are(o.unheard, 'hasn’t been listened to yet. Open it', 'haven’t been listened to yet. Open them')} once, then try again.` : '',
    o.gone ? `${are(o.gone, 'clip changed somewhere else and was', 'clips changed somewhere else and were')} left alone.` : '',
    o.same ? ((kind && ALIKE[kind]) ?? alike)[o.did ? 1 : 0](o.same) : '',
  ].filter(Boolean).join(' ');
}

/* ---------- Bringing files in ---------- */

/** At a time. It is said before anyone picks, and what is over is counted, never dropped quietly. */
export const MOST = 200;
export type Arrival = { name: string; /** The clip it became, or already was. */ key?: string; as: 'added' | 'here' | 'found' | 'other' | 'broken' | 'partly' | 'unkept' | 'over' | 'stopped'; why?: string };
/** Every file that came in is in exactly one of these. */
export function arrivalWords(all: readonly Arrival[]): string {
  const n = (as: Arrival['as']) => all.filter((a) => a.as === as).length;
  const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`;
  const bad = n('broken') + n('partly') + n('unkept');
  return [
    n('added') ? `${clips(n('added'))} added.` : '',
    n('found') ? `Found the video for ${clips(n('found'))}.` : '',
    n('here') ? `${n('here')} ${n('here') === 1 ? 'was' : 'were'} here already.` : '',
    n('other') ? `${files(n('other'))} ${n('other') === 1 ? 'isn’t a video' : 'aren’t videos'}.` : '',
    bad ? `${files(bad)} couldn’t be brought in.` : '',
    n('over') ? `${files(n('over'))} ${n('over') === 1 ? 'is' : 'are'} past the ${MOST} Tiltup takes at a time. Bring ${n('over') === 1 ? 'it' : 'them'} in next.` : '',
    n('stopped') ? `${files(n('stopped'))} ${n('stopped') === 1 ? 'was' : 'were'} left when you stopped.` : '',
  ].filter(Boolean).join(' ');
}
export const looksLikeVideo = ({ name, type }: { name: string; type: string }): boolean =>
  type.startsWith('video/') || (!type && /\.(mp4|m4v|mov|webm|mkv|avi)$/i.test(name));

/* ---------- Saving many ---------- */

export type SaveJob = {
  id: string; key: string; name: string; status: 'waiting' | 'running' | 'done' | 'failed' | 'stopped';
  /** The version this file is made from, known once it starts. */
  print?: string; file?: string; error?: string;
  /** The person asked for a file that already exists to be made once more. */
  again?: boolean;
};
export const going = (jobs: readonly SaveJob[]): boolean => jobs.some((j) => j.status === 'waiting' || j.status === 'running');

/** A new list starts when the last one is over. A clip already waiting isn't added twice: it goes out as it is when its turn comes. */
export function addJobs(jobs: readonly SaveJob[], add: ReadonlyArray<{ key: string; name: string; print: string; again?: boolean }>, id: () => string): SaveJob[] {
  const next: SaveJob[] = going(jobs) ? [...jobs] : [];
  for (const { key, name, print, again } of add) {
    if (next.some((j) => j.key === key && (j.status === 'waiting' || (j.status === 'running' && j.print === print)))) continue;
    const failed = next.findIndex((j) => j.key === key && (j.status === 'failed' || j.status === 'stopped'));
    const job: SaveJob = { id: id(), key, name, status: 'waiting', ...(again ? { again } : {}) };
    if (failed < 0) next.push(job); else next[failed] = job;
  }
  return next;
}
export const nextJob = (jobs: readonly SaveJob[]): SaveJob | undefined => (jobs.some((j) => j.status === 'running') ? undefined : jobs.find((j) => j.status === 'waiting'));
export const setJob = (jobs: readonly SaveJob[], id: string, now: Partial<SaveJob>): SaveJob[] => jobs.map((j) => (j.id === id ? { ...j, error: undefined, ...now } : j));
export const stopJobs = (jobs: readonly SaveJob[]): SaveJob[] => jobs.map((j) => (j.status === 'waiting' || j.status === 'running' ? { ...j, status: 'stopped' } : j));
/** Only what didn't get made. A finished file is never made again by this. */
export const retryJobs = (jobs: readonly SaveJob[]): SaveJob[] => jobs.map((j) => (j.status === 'failed' || j.status === 'stopped' ? { ...j, status: 'waiting', error: undefined, print: undefined } : j));

/** The list a closed tab left behind. Nothing starts by itself: what wasn't finished waits for the person. */
export function reopenJobs(raw: string | null): SaveJob[] {
  try {
    const kept: unknown = JSON.parse(raw ?? '[]');
    if (!Array.isArray(kept)) return [];
    const jobs = kept.filter((j): j is SaveJob => j && typeof j.id === 'string' && typeof j.key === 'string' && typeof j.name === 'string' && ['waiting', 'running', 'done', 'failed', 'stopped'].includes(j.status));
    return jobs.some((j) => j.status !== 'done') ? stopJobs(jobs) : [];
  } catch { return []; }
}

export function jobWords(jobs: readonly SaveJob[]): string {
  const n = (s: SaveJob['status']) => jobs.filter((j) => j.status === s).length;
  if (going(jobs)) return `Saving ${Math.min(jobs.length, jobs.length - n('waiting') - n('stopped'))} of ${jobs.length}`;
  return [n('done') ? `${n('done')} saved` : '', n('failed') ? `${n('failed')} didn’t save` : '', n('stopped') ? `${n('stopped')} not started` : ''].filter(Boolean).join(', ');
}

/** "clip.mp4" once, then "clip (2).mp4": a file from before is never written over. */
export function freeName(name: string, taken: (name: string) => boolean): string {
  const dot = name.lastIndexOf('.');
  for (let n = 1; ; n += 1) {
    const next = n === 1 ? name : `${name.slice(0, dot)} (${n})${name.slice(dot)}`;
    if (!taken(next)) return next;
  }
}
