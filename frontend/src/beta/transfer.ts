import { core, rememberOrigin } from './desktop';

type Details = { name: string; size: number; from: string | null; ticket: number | null };
type Host = EventTarget & { addEventListener(type: 'message', listen: (event: FileMessage) => void): void };
type FileMessage = Event & { data?: { tiltupClip?: number }; additionalObjects?: ArrayLike<FileSystemFileHandle> };

/** WebView2 hands over a read-only file on disk, sometimes before Momentsnip has named it. */
function listenForFiles() {
  const host = (window as unknown as { chrome?: { webview?: Host } }).chrome?.webview;
  const came = new Map<number, FileSystemFileHandle>();
  let tell = () => {};
  const listen = ({ data, additionalObjects }: FileMessage) => {
    const handle = additionalObjects?.[0];
    if (typeof data?.tiltupClip !== 'number' || !handle) return;
    came.set(data.tiltupClip, handle);
    tell();
  };
  host?.addEventListener('message', listen);
  return {
    get: (ticket: number) => new Promise<FileSystemFileHandle>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('The file never came')), 10_000);
      tell = () => {
        const handle = came.get(ticket);
        if (handle) { clearTimeout(timer); resolve(handle); }
      };
      tell();
    }),
    stop: () => host?.removeEventListener('message', listen as EventListener),
  };
}

async function inParts(size: number, progress: (percent: number) => void): Promise<Blob[]> {
  // Snapshot each IPC buffer as an immutable part so its JS backing store
  // can be collected before the next read. The File still holds the clip.
  const parts: Blob[] = [];
  let remaining = size;
  while (remaining > 0) {
    const bytes = await core().invoke<ArrayBuffer>('clip_chunk');
    if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== Math.min(remaining, 1024 * 1024))
      throw Error('Incomplete video');
    remaining -= bytes.byteLength;
    parts.push(new Blob([bytes]));
    progress(Math.floor(100 * (size - remaining) / size));
  }
  return parts;
}

/**
 * The clip Momentsnip has waiting, or, with `from`, the one an earlier edit was made from. No path
 * or address can choose another file. What Momentsnip refuses arrives as a sentence for the person.
 */
export async function receiveClip(progress: (percent: number) => void, from: string | null = null): Promise<File> {
  const files = listenForFiles();
  try {
    const clip = await core().invoke<Details>('take_clip', { from });
    if (!Number.isSafeInteger(clip.size) || clip.size <= 0) throw Error('Invalid transfer size');
    let parts: Blob[];
    if (clip.ticket === null) parts = await inParts(clip.size, progress);
    else {
      const file = await (await files.get(clip.ticket)).getFile();
      if (file.size !== clip.size) throw Error('Incomplete video');
      parts = [file];
      progress(100);
    }
    // A blob made from a file on disk still reads from the disk, so nothing is copied here.
    return rememberOrigin(new File(parts, clip.name, { type: 'video/mp4' }), clip.from);
  } finally {
    files.stop();
  }
}
