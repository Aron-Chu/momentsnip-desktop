import { keepEditsMs } from '../features/quickEditor/editStore';

/**
 * A picture and a label for each saved edit, and, where the browser allows it, a way back to the
 * original file. It sits beside the edits, never instead of them: losing it loses only pictures.
 */
export type ShelfState = 'Editing' | 'Ready' | 'Exported';

export type ShelfRow = {
  key: string;
  at: number;
  state: ShelfState;
  /** The original and the edit, as small webp stills. */
  wide: Blob | null;
  tall: Blob | null;
  /** Chrome and Edge can hand the same file back after one question. */
  handle?: FileSystemFileHandle;
  /** In Momentsnip Desktop: its own name for the clip, which it can hand over again. */
  origin?: string;
};

const DB = 'tiltup-shelf';
const ROWS = 'rows';

function open(): Promise<IDBDatabase | null> {
  return new Promise((done) => {
    try {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(ROWS, { keyPath: 'key' });
      request.onsuccess = () => done(request.result);
      request.onerror = () => done(null);
      request.onblocked = () => done(null);
    } catch {
      done(null);
    }
  });
}

async function run<T>(mode: IDBTransactionMode, work: (rows: IDBObjectStore) => IDBRequest<T> | void): Promise<T | null> {
  const db = await open();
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
  return new Map(rows.filter((row) => row.at > old).map((row) => [row.key, row]));
}

/** Keeps what the row already has where nothing new is given. */
export async function putOnShelf(key: string, next: Partial<Omit<ShelfRow, 'key' | 'at'>>): Promise<void> {
  const old = await run<ShelfRow | undefined>('readonly', (store) => store.get(key));
  const row: ShelfRow = { state: 'Editing', wide: null, tall: null, ...(old ?? {}), ...next, key, at: Date.now() };
  await run('readwrite', (store) => void store.put(row));
}

/** Drops rows whose edit is gone, so nothing outlives what it belongs to. */
export async function trimShelf(keep: ReadonlySet<string>): Promise<void> {
  await run('readwrite', (store) => {
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const at = cursor.result;
      if (!at) return;
      const row = at.value as ShelfRow;
      if (!keep.has(row.key) || row.at < Date.now() - keepEditsMs()) at.delete();
      at.continue();
    };
  });
}

export const clearShelf = (): Promise<unknown> => run('readwrite', (store) => void store.clear());

type Permission = { queryPermission?: (o: { mode: 'read' }) => Promise<string>; requestPermission?: (o: { mode: 'read' }) => Promise<string> };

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

export const canKeepHandles = (): boolean => typeof (window as unknown as Picker).showOpenFilePicker === 'function';

/** Null when the person closes the window without picking. */
export async function pickVideo(): Promise<{ file: File; handle: FileSystemFileHandle } | null> {
  try {
    const [handle] = await (window as unknown as Required<Picker>).showOpenFilePicker({
      types: [{ description: 'Video', accept: { 'video/*': ['.mp4', '.mov', '.m4v', '.webm', '.mkv'] } }],
    });
    return { file: await handle.getFile(), handle };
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
