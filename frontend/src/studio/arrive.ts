import { detectAudioSilences } from '../features/quickEditor/audioEngine';
import { relativeSilenceThresholdDb } from '../features/quickEditor/audioDsp';
import { cutQuietGaps, deadAirLeft, zapNeedsConfirm } from '../features/quickEditor/deck';
import { editKey, editStore, matchEditSource, toSavedEdit } from '../features/quickEditor/editStore';
import { renderCompositeFrame } from '../features/quickEditor/canvasRenderer';
import { findMissingFootage } from '../features/quickEditor/footage';
import { syncWallToState } from '../features/quickEditor/formats';
import { createInitialEditorState, getOutputDimensions, outputTimeToSourceTime, padSilences, totalOutputDuration, type QuickEditorState } from '../features/quickEditor/model';
import { measureVideoEnd, measureVideoRate, startingFps } from '../features/quickEditor/sourceDuration';
import { browserAudioDeps, readSourceAudio, soundOf } from '../features/quickEditor/sourceAudio';
import { pictured, sourceVideo } from '../features/quickEditor/SourceVideo';
import { inDesktop, WHO } from '../features/quickEditor/here';
import { looksLikeVideo, MOST, type Arrival, type Facts } from './batch';
import { getPrefs, startWith } from './prefs';
import { fileFromHandle, handleIs, putOnShelf, readShelf, still, type Picked } from './shelf';

/* ---------- The videos themselves, for as long as this page is open ---------- */

const held = new Map<string, File>();
/** A video known to belong to this edit. */
export const hold = (key: string, file: File): void => { held.set(key, file); };
export const heldFile = (key: string): File | undefined => held.get(key);
/** The file, unless it was changed or moved on disk since it was opened. The browser won't read that one again, but may read a fresh copy. */
export const asOpened = async (file: File | undefined): Promise<File | null> => {
  try { await file?.slice(0, 1).arrayBuffer(); return file ?? null; } catch { return null; }
};
export const letGo = (key?: string): void => { if (key === undefined) held.clear(); else held.delete(key); };

/** The video of a saved edit, checked to be the very same one. Asking the browser needs a press, so `ask` is for those. */
export async function videoOf(key: string, handle: FileSystemFileHandle | undefined, ask: boolean, signal?: AbortSignal): Promise<File | null> {
  const known = await asOpened(held.get(key));
  if (known) return known;
  held.delete(key);
  if (!handle || (!ask && (await handleIs(handle)) !== 'open')) return null;
  const file = await fileFromHandle(handle);
  if (!file || !(await matchEditSource(file, key, signal))) return null;
  hold(key, file);
  return file;
}

/* ---------- What came in ---------- */

type Entry = { isFile: boolean; isDirectory: boolean; file?: (ok: (f: File) => void, no: () => void) => void; createReader?: () => { readEntries: (ok: (all: Entry[]) => void, no: () => void) => void } };
type Folder = FileSystemDirectoryHandle & { values: () => AsyncIterable<FileSystemHandle> };

async function inFolder(folder: Folder, into: Picked[]): Promise<void> {
  for await (const one of folder.values()) {
    if (one.kind === 'directory') await inFolder(one as Folder, into);
    else into.push({ file: await (one as FileSystemFileHandle).getFile(), handle: one as FileSystemFileHandle });
  }
}
async function inEntry(entry: Entry, into: Picked[]): Promise<void> {
  if (entry.isFile) {
    const file = await new Promise<File | null>((ok) => entry.file!(ok, () => ok(null)));
    if (file) into.push({ file });
    return;
  }
  const reader = entry.createReader!();
  // A folder is read a hundred at a time, until there is nothing more.
  for (;;) {
    const some = await new Promise<Entry[]>((ok) => reader.readEntries(ok, () => ok([])));
    if (!some.length) return;
    for (const one of some) await inEntry(one, into);
  }
}
/** By name, the way a person would count: 2 before 10. */
const byName = new Intl.Collator(undefined, { numeric: true });
const inOrder = (all: Picked[]) => all.sort((a, b) => byName.compare(a.file.webkitRelativePath || a.file.name, b.file.webkitRelativePath || b.file.name));

/** Every file that was dropped, folders and what is in them too. The browser forgets the drop at once, so all of it is asked for before anything waits. */
export function dropped(data: DataTransfer): { files: number; folder: boolean; read: () => Promise<Picked[]> } {
  const items = [...data.items].filter((i) => i.kind === 'file');
  const loose = [...data.files];
  const all = items.map((item) => {
    const entry = item.webkitGetAsEntry?.() as Entry | null;
    const file = item.getAsFile();
    // WebView2 never finishes reading a folder that came this way, and Desktop keeps no links to files.
    const handle = inDesktop ? undefined : (item as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> }).getAsFileSystemHandle?.().catch(() => null);
    return { entry, file, handle };
  });
  return {
    files: items.length || loose.length,
    folder: all.some((one) => one.entry?.isDirectory),
    read: async () => {
      if (!all.length) return loose.map((file) => ({ file }));
      const into: Picked[] = [];
      for (const { entry, file, handle } of all) {
        const got = await handle;
        if (got?.kind === 'directory') await inFolder(got as Folder, into);
        else if (entry?.isDirectory) await inEntry(entry, into);
        else if (file) into.push({ file, ...(got ? { handle: got as FileSystemFileHandle } : {}) });
      }
      return all.some((one) => one.entry?.isDirectory) ? inOrder(into) : into;
    },
  };
}

type FolderPicker = { showDirectoryPicker?: (o?: object) => Promise<FileSystemDirectoryHandle> };
/** Not in Desktop: finished videos go to the downloads there, so they reach the Momentsnip library. */
export const canPickFolder = (): boolean => !inDesktop && typeof (window as unknown as FolderPicker).showDirectoryPicker === 'function';
export const pickFolder = (mode: 'read' | 'readwrite'): Promise<FileSystemDirectoryHandle | null> =>
  (window as unknown as Required<FolderPicker>).showDirectoryPicker({ mode, id: mode === 'read' ? 'tiltup-in' : 'tiltup-out' }).catch(() => null);
export async function filesIn(folder: FileSystemDirectoryHandle): Promise<Picked[]> {
  const into: Picked[] = [];
  await inFolder(folder as Folder, into);
  return inOrder(into);
}

/* ---------- One video, read ---------- */

class CannotRead extends Error {}
const once = (video: HTMLVideoElement, event: string, signal: AbortSignal, ms = 20_000) => new Promise<void>((ok, no) => {
  const timer = window.setTimeout(() => { off(); no(new CannotRead(`${WHO} took too long to read it.`)); }, ms);
  const yes = () => { off(); ok(); };
  const bad = () => { off(); no(new CannotRead(`${WHO} can’t play it. Save it as an MP4 (H.264) or WebM and bring it in again.`)); };
  const stop = () => { off(); no(new DOMException('Stopped', 'AbortError')); };
  const off = () => { window.clearTimeout(timer); video.removeEventListener(event, yes); video.removeEventListener('error', bad); signal.removeEventListener('abort', stop); };
  video.addEventListener(event, yes, { once: true });
  video.addEventListener('error', bad, { once: true });
  signal.addEventListener('abort', stop, { once: true });
});

/** The picture of an edit at one moment, from a video that is already there or from a still of it. */
export function drawEdit(canvas: HTMLCanvasElement, from: HTMLVideoElement | ImageBitmap, state: QuickEditorState, at: number, height: number): void {
  const [fromW, fromH] = from instanceof HTMLVideoElement ? [from.videoWidth, from.videoHeight] : [from.width, from.height];
  const out = getOutputDimensions(state.aspect);
  const scale = height / out.height;
  const [w, h] = [Math.max(1, Math.round(out.width * scale)), Math.max(1, Math.round(height))];
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  const ctx = canvas.getContext('2d');
  if (!ctx || (from instanceof HTMLVideoElement && from.readyState < 2)) return;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  renderCompositeFrame(ctx, from, fromW, fromH, state, at, { filterScale: scale });
}

/** Opens a video off the page, for as long as `use` takes. */
export async function withVideo<T>(file: Blob, signal: AbortSignal, use: (video: HTMLVideoElement) => Promise<T>): Promise<T> {
  const url = URL.createObjectURL(file);
  const [video, remove] = sourceVideo();
  try {
    const ready = once(video, 'loadeddata', signal);
    video.src = url;
    await ready;
    return await use(video);
  } finally {
    remove();
    URL.revokeObjectURL(url);
  }
}
async function seek(video: HTMLVideoElement, to: number, signal: AbortSignal): Promise<void> {
  if (Math.abs(video.currentTime - to) < 0.01) return;
  const there = once(video, 'seeked', signal);
  video.currentTime = to;
  await there;
}

const momentOf = (state: QuickEditorState) => Math.min(1, totalOutputDuration(state) / 4);
/** The edit's picture again after a change, from the still that is kept. The video itself isn't needed. */
export async function redraw(wide: Blob, state: QuickEditorState): Promise<Blob | null> {
  const from = await createImageBitmap(wide);
  const canvas = document.createElement('canvas');
  drawEdit(canvas, from, state, momentOf(state), 480);
  from.close();
  return still(canvas, 480);
}

/** Both pictures of a clip, from a moment a little way in so it isn't a black first frame. */
export async function pictures(video: HTMLVideoElement, state: QuickEditorState, signal: AbortSignal): Promise<{ wide: Blob | null; tall: Blob | null }> {
  const at = momentOf(state);
  await seek(video, outputTimeToSourceTime(state, at).sourceTime, signal);
  await pictured(video);
  const canvas = document.createElement('canvas');
  drawEdit(canvas, video, state, at, 480);
  const [wide, tall] = await Promise.all([still(video, 480), still(canvas, 480)]);
  return { wide, tall };
}

async function bringOne({ file, handle }: Picked, added: number, signal: AbortSignal): Promise<Arrival> {
  const { name } = file;
  if (!looksLikeVideo(file)) return { name, as: 'other' };
  return withVideo(file, signal, async (video) => {
    const stated = Number.isFinite(video.duration) && video.duration > 0.1 ? video.duration : undefined;
    const end = stated === undefined || file.type === 'video/mp4' || /\.mp4$/i.test(name) ? await measureVideoEnd(file, signal, stated).catch(() => null) : null;
    const length = stated ?? end;
    signal.throwIfAborted();
    if (length === null) return { name, as: 'broken', why: 'Its length can’t be read. Save it as an MP4 and bring it in again.' };
    if (!video.videoWidth) return { name, as: 'broken', why: 'Its picture can’t be shown here. Save it as an MP4 (H.264) and bring it in again.' };
    const missing = await findMissingFootage(file, length, signal).catch(() => null);
    signal.throwIfAborted();
    if (missing) {
      return missing.usable === 0
        ? { name, as: 'broken', why: 'None of its picture is in the file. Download or export it again.' }
        : { name, as: 'partly', why: 'Part of it is missing. Open it by itself to use the part that’s there.' };
    }
    const key = await editKey(file, length, video.videoWidth, video.videoHeight, signal);
    signal.throwIfAborted();
    if (!key) return { name, as: 'unkept', why: 'It matches more than one of your edits. Open it by itself to choose.' };

    const old = await editStore.load(key);
    if (old) {
      const row = (await readShelf()).get(key);
      const had = Boolean(heldFile(key)) || (await handleIs(row?.handle)) !== 'gone';
      hold(key, file);
      if (handle || !row) await putOnShelf(key, handle ? { handle } : {});
      return { name, key, as: had ? 'here' : 'found' };
    }

    const facts = await hear(file, length, signal);
    signal.throwIfAborted();
    const initial = createInitialEditorState(length);
    initial.segments[0].sourceEnd = end ?? length;
    initial.fps = await startingFps(await measureVideoRate(file, signal).catch(() => null));
    signal.throwIfAborted();
    let { state, wall } = startWith(getPrefs(), initial);
    wall = syncWallToState(wall, state);
    // The person's own setting for new clips. With the versions on, those cut the quiet themselves.
    const { quiet, first } = getPrefs();
    const air = facts ? deadAirLeft(state, facts.silences).seconds : 0;
    if (first === 'editor' && quiet === 'cut' && air >= 0.3 && !zapNeedsConfirm(air, totalOutputDuration(state))) state = cutQuietGaps(state, facts!.silences);
    if (!(await editStore.save({ key, revision: null }, toSavedEdit(key, state, wall, Date.now())))) {
      return { name, as: 'unkept', why: `${WHO} has no room to keep it. Delete some edits and bring it in again.` };
    }
    hold(key, file);
    const two = await pictures(video, state, signal).catch(() => ({ wide: null, tall: null }));
    await putOnShelf(key, { ...two, added, ...(facts ? { facts } : {}), ...(handle ? { handle } : {}) });
    return { name, key, as: 'added' };
  });
}

/** What is heard in a video. Undefined when its sound can't be read here, which is never the same as quiet. */
export async function hear(file: File, length: number, signal: AbortSignal): Promise<Facts | undefined> {
  const read = await readSourceAudio(file, browserAudioDeps(), signal);
  if (read.kind === 'none') return { silences: [], hasSound: false };
  const sound = soundOf(read);
  if (!sound) return undefined;
  // The same measure the editor starts with, so a clip has the same quiet here and there.
  const channels = Array.from({ length: sound.numberOfChannels }, (_, i) => sound.getChannelData(i));
  const quiet = detectAudioSilences(sound, Math.round(relativeSilenceThresholdDb(channels, sound.sampleRate)));
  return { silences: padSilences(quiet, 0.08, undefined, length), hasSound: true };
}

/** One after another, so a big folder never holds more than one video open. Every file ends in exactly one place. */
export async function bringIn(all: readonly Picked[], signal: AbortSignal, step: (n: number, name: string) => void): Promise<Arrival[]> {
  const done: Arrival[] = [];
  const now = Date.now();
  let videos = 0;
  for (const [i, one] of all.entries()) {
    const { name } = one.file;
    if (signal.aborted) { done.push({ name, as: 'stopped' }); continue; }
    if (looksLikeVideo(one.file) && (videos += 1) > MOST) { done.push({ name, as: 'over' }); continue; }
    step(i + 1, name);
    try {
      // Newest first on the wall, so the first of these gets the latest time.
      done.push(await bringOne(one, now + all.length - i, signal));
    } catch (err) {
      if (signal.aborted) done.push({ name, as: 'stopped' });
      else done.push({ name, as: 'broken', why: err instanceof CannotRead ? err.message : 'It can’t be read. Check that it still plays, then bring it in again.' });
    }
  }
  return done;
}

/** Matches picked files to clips whose video is missing, by what is in them and not by name. Says which clips it found, and which files belong to none. */
export async function findVideos(all: readonly Picked[], keys: readonly string[], signal: AbortSignal): Promise<{ found: string[]; strangers: string[] }> {
  const left = new Set(keys);
  const strangers: string[] = [];
  for (const { file, handle } of all) {
    let mine: string | undefined;
    // Two edits of one video both get it. A different size answers at once, so this stays quick.
    for (const key of left) {
      if (!(await matchEditSource(file, key, signal))) continue;
      hold(key, file);
      if (handle) await putOnShelf(key, { handle });
      left.delete(key);
      mine = key;
    }
    if (!mine) strangers.push(file.name);
  }
  return { found: keys.filter((k) => !left.has(k)), strangers };
}
