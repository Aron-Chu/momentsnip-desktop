import { useSyncExternalStore } from 'react';
import { expectVideo, onDisk } from '../beta/desktop';
import { inDesktop } from '../features/quickEditor/here';
import { CANNOT_MAKE_MP4, canMakeMp4 } from '../features/quickEditor/browserSupport';
import { editSource, editStore, restoreSavedEdit } from '../features/quickEditor/editStore';
import { exportEditedMp4, exportProblem } from '../features/quickEditor/exporter';
import { createExportQueue, jobState } from '../features/quickEditor/exportQueue';
import { clipName, formatOfState, syncWallToState, type WallState } from '../features/quickEditor/formats';
import type { QuickEditorState } from '../features/quickEditor/model';
import { browserAudioDeps, readSourceAudio, sourceAudioProblem } from '../features/quickEditor/sourceAudio';
import { downloadBlob } from '../pages/QuickEditor';
import { asOpened, hear, videoOf } from './arrive';
import { addJobs, freeName, going, nextJob, printOf, reopenJobs, retryJobs, setJob, stopJobs, type SaveJob } from './batch';
import { isCaptioned } from './checks';
import { getPrefs } from './prefs';
import { fileFromHandle, keepFolder, keptFolder, madeOnShelf, mayWrite, putOnShelf, readShelf } from './shelf';

/**
 * Saves clips one after another, wherever the person is in Tiltup. The list is kept, so closing the
 * tab loses nothing that was finished, and only one tab at a time works on it.
 */
export type Saving = { jobs: SaveJob[]; percent: number; folder: string | null };
/** The clip that is open now, as it is on screen this moment. */
export type Live = { key: string; file: File; state: QuickEditorState; wall: WallState; music: AudioBuffer | null } | null;

const KEEP = 'tiltup-saving';
const LOCK = 'tiltup-saving';
let now: Saving = { jobs: [], percent: 0, folder: null };
let folder: FileSystemDirectoryHandle | null = null;
/** The folder as it was last written down beside the list. */
let noted: FileSystemDirectoryHandle | null = null;
let live: () => Live = () => null;
let example: (key: string) => Promise<File | null> = async () => null;
let running = false;
let stop: { id: string; now: AbortController } | null = null;
const heard = new Set<() => void>();
const news = new Set<(key: string) => void>();

function say(next: Partial<Saving>, keep = true): void {
  now = { ...now, ...next };
  if (keep) {
    const left = now.jobs.some((j) => j.status !== 'done');
    try {
      if (left) localStorage.setItem(KEEP, JSON.stringify(now.jobs)); else localStorage.removeItem(KEEP);
    } catch { /* The list still works for as long as the page is open. */ }
    noteFolder(left ? folder : null);
  }
  heard.forEach((tell) => tell());
}
function noteFolder(next: FileSystemDirectoryHandle | null): void {
  if (next === noted) return;
  noted = next;
  void keepFolder(next);
}
export const useSaving = (): Saving => useSyncExternalStore((tell) => { heard.add(tell); return () => heard.delete(tell); }, () => now);
export const onMade = (tell: (key: string) => void): (() => void) => { news.add(tell); return () => { news.delete(tell); }; };
export function setLive(next: () => Live, load: (key: string) => Promise<File | null>): void { live = next; example = load; }

const lock = <T,>(work: (mine: boolean) => Promise<T>): Promise<T> =>
  (navigator.locks ? navigator.locks.request(LOCK, { ifAvailable: true }, (got) => work(Boolean(got))) : work(true)) as Promise<T>;

/** What a closed tab left, unless another tab is still working on it. */
export async function reopenSaving(): Promise<void> {
  if (now.jobs.length) return;
  let raw: string | null = null;
  try { raw = localStorage.getItem(KEEP); } catch { return; }
  const left = reopenJobs(raw);
  if (!left.length) return;
  const into = await keptFolder();
  await lock(async (mine) => {
    if (!mine || now.jobs.length) return;
    folder = noted = into;
    say({ jobs: left, folder: into?.name ?? null }, false);
  });
}

export type Ask = { key: string; name: string; print: string; again?: boolean };
/** 'elsewhere' when another tab is saving, since two would write over each other's list. */
export async function saveClips(clips: readonly Ask[]): Promise<'ok' | 'elsewhere'> {
  return begin(() => addJobs(now.jobs, clips, () => crypto.randomUUID()));
}
export const carryOn = (): Promise<'ok' | 'elsewhere'> => begin(() => retryJobs(now.jobs));
export const tryAgain = (id: string): Promise<'ok' | 'elsewhere'> => begin(() => setJob(now.jobs, id, { status: 'waiting', print: undefined }));

function begin(next: () => SaveJob[]): Promise<'ok' | 'elsewhere'> {
  if (running) { say({ jobs: next() }); return Promise.resolve('ok'); }
  return new Promise((answer) => {
    void lock(async (mine) => {
      if (!mine) { answer('elsewhere'); return; }
      running = true;
      say({ jobs: next() });
      answer('ok');
      try { await work(); } finally { running = false; }
    });
  });
}

export function stopAll(): void {
  say({ jobs: stopJobs(now.jobs) });
  stop?.now.abort();
}
export function stopOne(id: string): void {
  const job = now.jobs.find((j) => j.id === id);
  if (!job || (job.status !== 'waiting' && job.status !== 'running')) return;
  say({ jobs: setJob(now.jobs, id, { status: 'stopped' }) });
  if (stop?.id === id) stop.now.abort();
}
export const clearList = (): void => { if (!going(now.jobs)) say({ jobs: [] }); };
/** A clip whose edit was deleted has nothing left to save. */
export function forget(key?: string): void {
  if (stop && (key === undefined || now.jobs.find((j) => j.id === stop!.id)?.key === key)) stop.now.abort();
  say({ jobs: key === undefined ? [] : now.jobs.filter((j) => j.key !== key) });
}

export function setFolder(next: FileSystemDirectoryHandle | null): void {
  folder = next;
  say({ folder: next?.name ?? null });
}
/** Asked for before anything is made, since only a press can ask. False when the files go to the downloads after all. */
export async function readyFolder(): Promise<boolean> {
  if (!folder || await mayWrite(folder)) return true;
  setFolder(null);
  return false;
}

/** To the folder that was picked, beside whatever is there already, or to the downloads. */
async function deliver(blob: Blob, name: string): Promise<string> {
  if (!folder) {
    expectVideo(name);
    downloadBlob(blob, name);
    if (!inDesktop) return name;
    const file = await onDisk();
    if (!file) throw new Error('It didn’t reach your downloads. Check that there is free space, then try again.');
    return file;
  }
  const taken = new Set<string>();
  for await (const one of (folder as FileSystemDirectoryHandle & { keys: () => AsyncIterable<string> }).keys()) taken.add(one.toLowerCase());
  const free = freeName(name, (n) => taken.has(n.toLowerCase()));
  const file = await (await folder.getFileHandle(free, { create: true })).createWritable();
  try {
    await file.write(blob);
    await file.close();
  } catch (err) {
    await file.abort().catch(() => {});
    await folder.removeEntry(free).catch(() => {});
    throw err;
  }
  return free;
}

async function work(): Promise<void> {
  if (!(await canMakeMp4())) {
    say({ jobs: now.jobs.map((j) => (j.status === 'waiting' ? { ...j, status: 'failed', error: CANNOT_MAKE_MP4 } : j)) });
    return;
  }
  for (let job = nextJob(now.jobs); job; job = nextJob(now.jobs)) {
    const { id } = job;
    const control = new AbortController();
    stop = { id, now: control };
    say({ jobs: setJob(now.jobs, id, { status: 'running' }), percent: 0 });
    try {
      const done = await makeOne(job, control.signal);
      say({ jobs: setJob(now.jobs, id, { status: 'done', ...done }) });
      news.forEach((tell) => tell(job!.key));
    } catch (err) {
      // Stopping has already said so in the list, for this one or for all of them.
      if (!control.signal.aborted) say({ jobs: setJob(now.jobs, id, { status: 'failed', error: err instanceof DOMException ? 'The file couldn’t be written. Check the folder and its free space, then try again.' : exportProblem(err) }) });
    }
    stop = null;
  }
}

async function makeOne(job: SaveJob, signal: AbortSignal): Promise<{ print: string; file: string }> {
  const source = editSource(job.key);
  if (!source) throw new Error('This edit can’t be opened any more.');
  const row = (await readShelf()).get(job.key);
  const open = live();
  const here = open?.key === job.key ? open : null;
  let edit: { state: QuickEditorState; wall: WallState } | null = here;
  if (!edit) {
    const saved = await editStore.load(job.key);
    edit = saved && restoreSavedEdit(saved, source.duration);
  }
  if (!edit) throw new Error('Its edit is gone. It may have been deleted in another tab.');
  const { state } = edit;
  const wall = syncWallToState(edit.wall, state);
  // Everything from here on is this one version, whatever is changed on screen meanwhile.
  const print = printOf(state);
  signal.throwIfAborted();
  say({ jobs: setJob(now.jobs, job.id, { status: 'running', print }) });
  const before = row?.made?.find((m) => m.print === print);
  if (before && !job.again) return { print, file: before.name };

  const file = (await asOpened(here?.file)) ?? (await videoOf(job.key, row?.handle, false, signal)) ?? (await example(job.key));
  signal.throwIfAborted();
  if (!file) throw new Error('Its video isn’t here. Find the file, then try again.');
  const audio = await readSourceAudio(file, browserAudioDeps(), signal);
  signal.throwIfAborted();
  const unheard = audio.kind === 'failed' ? sourceAudioProblem(audio) : null;
  if (unheard) throw new Error(`${unheard} Open the clip to save it without its sound.`);
  if (!row?.facts) void hear(file, source.duration, signal).then((facts) => facts && putOnShelf(job.key, { facts })).catch(() => {});

  const smaller = getPrefs().quality === 'smaller';
  const captioned = isCaptioned(state);
  const [out] = createExportQueue([formatOfState(state)], clipName(source.name), captioned, smaller);
  const { blob } = await exportEditedMp4(file, audio, jobState(state, wall, out.id), {
    includeCaptions: captioned, smaller, musicBuffer: here?.music ?? null, signal,
    onProgress: ({ percent }) => { if (Math.round(percent) !== now.percent) say({ percent: Math.round(percent) }, false); },
  });
  signal.throwIfAborted();
  const name = await deliver(blob, out.fileName);
  await madeOnShelf(job.key, { print, name, at: Date.now() });
  return { print, file: name };
}

/** A folder picked before can need a new yes, which only a press can ask for. */
export async function readyFiles(handles: ReadonlyArray<FileSystemFileHandle | undefined>): Promise<void> {
  for (const handle of handles) await fileFromHandle(handle);
}
