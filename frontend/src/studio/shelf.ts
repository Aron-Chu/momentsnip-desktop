import { keepEditsMs } from '../features/quickEditor/editStore';
import { inDesktop } from '../features/quickEditor/here';
import type { Facts, Made } from './batch';

/**
 * A picture and a label for each saved edit, and, where the browser allows it, a way back to the
 * original file. It sits beside the edits, never instead of them: losing it loses only pictures.
 */
export type ShelfRow = {
  key: string;
  at: number;
  /** The original and the edit, as small webp stills. */
  wide: Blob | null;
  tall: Blob | null;
  /** Chrome and Edge can hand the same file back after one question. */
  handle?: FileSystemFileHandle;
  /** In Momentsnip Desktop: its own name for the clip, which it can hand over again. */
  origin?: string;
  /** What was heard in it. Missing until someone has opened it or brought it in. */
  facts?: Facts;
  /** The version the person said is fine as it is. */
  okd?: string;
  /** The files made from it, newest last, each with the version it was made from. */
  made?: Made[];
  /** When its pictures were last drawn. */
  drawn?: number;
  /** Where it stands among the others. It stays put when the edit changes. */
  added?: number;
};

/**
 * WebView2 stores a way back to a file but never answers when it is read back: asking about it, opening it
 * and even storing its row again all wait for ever. So Momentsnip Desktop keeps none. Videos are held while
 * the window is open and chosen again after that, as in Safari.
 */
const keepable = <T extends { handle?: unknown }>(row: T): T => {
  if (!inDesktop || !row.handle) return row;
  const { handle: _, ...rest } = row;
  return rest as T;
};

const DB = 'tiltup-shelf';
const ROWS = 'rows';

function open(name = DB): Promise<IDBDatabase | null> {
  return new Promise((done) => {
    try {
      const request = indexedDB.open(name, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(ROWS, { keyPath: 'key' });
      request.onsuccess = () => done(request.result);
      request.onerror = () => done(null);
      request.onblocked = () => done(null);
    } catch {
      done(null);
    }
  });
}

async function run<T>(mode: IDBTransactionMode, work: (rows: IDBObjectStore) => IDBRequest<T> | void, name?: string): Promise<T | null> {
  const db = await open(name);
  if (!db) return null;
  return new Promise((done) => {
    try {
      const tx = db.transaction(ROWS, mode);
      const request = work(tx.objectStore(ROWS));
      tx.oncomplete = () => { db.close(); done(request ? request.result : null); };
      tx.onerror = tx.onabort = () => { db.close(); done(null); };
    } catch {
      db.close();
      done(null);
    }
  });
}

export async function readShelf(): Promise<Map<string, ShelfRow>> {
  const rows = (await run<ShelfRow[]>('readonly', (store) => store.getAll())) ?? [];
  const old = Date.now() - keepEditsMs();
  return new Map(rows.filter((row) => row.at > old).map((row) => [row.key, keepable(row)]));
}

type ShelfNext = Partial<Omit<ShelfRow, 'key' | 'at'>>;

/** Keeps what the row already has where nothing new is given. Read and written in one go, so two at once both count. */
export async function putOnShelf(key: string, next: ShelfNext | ((old: ShelfRow | undefined) => ShelfNext)): Promise<void> {
  await run('readwrite', (store) => {
    const read = store.get(key) as IDBRequest<ShelfRow | undefined>;
    read.onsuccess = () => {
      const old = read.result;
      const at = Date.now();
      const now = typeof next === 'function' ? next(old) : next;
      store.put(keepable({
        wide: null, tall: null, added: old?.at ?? at, ...(old ?? {}), ...now, ...(now.wide || now.tall ? { drawn: at } : {}), key, at,
      } satisfies ShelfRow));
    };
  });
}

/** Files made from one edit. The last few are enough to know a version was saved. */
const MADE = 12;
export const madeOnShelf = (key: string, made: Made): Promise<void> =>
  putOnShelf(key, (old) => ({ made: [...(old?.made ?? []).filter((m) => m.print !== made.print), made].slice(-MADE) }));

export const offShelf = (key: string): Promise<unknown> => run('readwrite', (store) => void store.delete(key));

/** Drops rows whose edit is gone, so nothing outlives what it belongs to. A new one can be a moment ahead of its edit. */
export async function trimShelf(keep: ReadonlySet<string>): Promise<void> {
  await run('readwrite', (store) => {
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return;
      const row = at.value as ShelfRow;
      if ((!keep.has(row.key) && row.at < Date.now() - 60_000) || row.at < Date.now() - keepEditsMs()) at.delete();
      at.continue();
    };
  });
}

export const clearShelf = (): Promise<unknown> => run('readwrite', (store) => void store.clear());

/** The folder an unfinished list was being saved into, so carrying on after a reload goes to the same place. */
const FOLDER = 'tiltup-folder';
export const keepFolder = (handle: FileSystemDirectoryHandle | null): Promise<unknown> => run('readwrite', (store) => void (handle && !inDesktop ? store.put({ key: 'out', handle }) : store.clear()), FOLDER);
export const keptFolder = async (): Promise<FileSystemDirectoryHandle | null> => inDesktop ? null : (await run<{ handle?: FileSystemDirectoryHandle } | undefined>('readonly', (store) => store.get('out'), FOLDER))?.handle ?? null;

type Mode = { mode: 'read' | 'readwrite' };
type Permission = { queryPermission?: (o: Mode) => Promise<string>; requestPermission?: (o: Mode) => Promise<string> };

/** Whether files can be put in it, after the browser asks where it has to. */
export async function mayWrite(handle: FileSystemDirectoryHandle): Promise<boolean> {
  try {
    const gate = handle as FileSystemDirectoryHandle & Permission;
    const ask = { mode: 'readwrite' } as const;
    if (!gate.queryPermission) return true;
    return (await gate.queryPermission(ask)) === 'granted' || (await gate.requestPermission?.(ask)) === 'granted';
  } catch {
    return false;
  }
}

/** Whether the browser still lets this page read the file, without asking anyone. */
export async function handleIs(handle: FileSystemFileHandle | undefined): Promise<'open' | 'asks' | 'gone'> {
  if (!handle) return 'gone';
  try {
    const may = await (handle as FileSystemFileHandle & Permission).queryPermission?.({ mode: 'read' });
    if (may === 'prompt') return 'asks';
    if (may === 'denied') return 'gone';
    await handle.getFile();
    return 'open';
  } catch {
    return 'gone';
  }
}

/** The original again, after the browser asks; null means the person picks it by hand. */
export async function fileFromHandle(handle: FileSystemFileHandle | undefined): Promise<File | null> {
  if (!handle) return null;
  try {
    const gate = handle as FileSystemFileHandle & Permission;
    const ask = { mode: 'read' } as const;
    if ((await gate.queryPermission?.(ask)) !== 'granted' && (await gate.requestPermission?.(ask)) !== 'granted') return null;
    return await handle.getFile();
  } catch {
    return null;
  }
}

type Picker = { showOpenFilePicker?: (o: object) => Promise<FileSystemFileHandle[]> };

export const canKeepHandles = (): boolean => !inDesktop && typeof (window as unknown as Picker).showOpenFilePicker === 'function';

export type Picked = { file: File; handle?: FileSystemFileHandle };

/** One or many. Null when the person closes the window without picking. */
export async function pickVideos(): Promise<Picked[] | null> {
  try {
    const handles = await (window as unknown as Required<Picker>).showOpenFilePicker({
      multiple: true,
      types: [{ description: 'Videos', accept: { 'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv'] } }],
    });
    return await Promise.all(handles.map(async (handle) => ({ file: await handle.getFile(), handle })));
  } catch {
    return null;
  }
}

/** A small still of any canvas or video, fitted inside `max` pixels of height. */
export async function still(from: HTMLCanvasElement | HTMLVideoElement | null, max = 240): Promise<Blob | null> {
  if (!from) return null;
  const w = from instanceof HTMLVideoElement ? from.videoWidth : from.width;
  const h = from instanceof HTMLVideoElement ? from.videoHeight : from.height;
  if (w < 2 || h < 2) return null;
  const canvas = document.createElement('canvas');
  canvas.height = Math.min(max, h);
  canvas.width = Math.max(1, Math.round((w * canvas.height) / h));
  canvas.getContext('2d')?.drawImage(from, 0, 0, canvas.width, canvas.height);
  return new Promise((done) => canvas.toBlob(done, 'image/webp', 0.78));
}
