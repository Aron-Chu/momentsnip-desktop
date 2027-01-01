import { inDesktop } from '../features/quickEditor/here';

/** What Momentsnip Desktop does for Tiltup. In a browser nothing here is ever called. */
type Channel<T> = { onmessage: (message: T) => void };
type Core = { invoke<T>(command: string, args?: object): Promise<T>; Channel: new <T>() => Channel<T> };
export const core = (): Core => (window as unknown as { __TAURI__: { core: Core } }).__TAURI__.core;

/** Opens one of Tiltup's own links in the person's browser. Desktop only knows the links Tiltup ships with. */
export const openPage = (address: string): Promise<void> => core().invoke('open_page', { address });

/* ---------- Which clip in Momentsnip a file came from ---------- */

const origins = new WeakMap<File, string>();
/** Momentsnip's own name for the clip. It is no path, and it means nothing outside Desktop. */
export const originOf = (file: File): string | undefined => origins.get(file);
export function rememberOrigin(file: File, origin: string | null): File {
  if (origin) origins.set(file, origin);
  return file;
}

/* ---------- The finished video, once Windows has it on disk ---------- */

export type Act = 'show' | 'open' | 'copy' | 'keep';
export type Landed = {
  state: 'saving' | 'saved' | 'lost';
  id: number | null;
  /** The name it has on disk, which can end in (1). */
  name: string;
  /** In the Momentsnip library: null while that is being tried or when nobody wants it. */
  kept: boolean | null;
};

let landed: Landed | null = null;
const watchers = new Set<() => void>();
const say = (next: Landed) => { landed = next; watchers.forEach((tell) => tell()); };
export const landing = {
  now: (): Landed | null => landed,
  watch: (tell: () => void) => { watchers.add(tell); return () => { watchers.delete(tell); }; },
};

/** The same choice Momentsnip's own library keeps: both windows share it. */
const addsByItself = (): boolean => {
  try { return localStorage.getItem('momentsnip.library.autoIndex') !== 'no'; } catch { return true; }
};

export const finishedAct = (id: number, act: Act): Promise<string | null> => core().invoke('finished_act', { id, act });

/** Called as a video is handed to the downloads: what was said about the last one no longer counts. */
export function expectVideo(name: string): void {
  if (inDesktop) say({ state: 'saving', id: null, name, kept: null });
}

export function heardBack({ id, name }: { id: number | null; name: string }): void {
  if (id === null) { say({ state: 'lost', id, name, kept: null }); return; }
  say({ state: 'saved', id, name, kept: null });
  if (!addsByItself()) return;
  const settle = (kept: boolean) => { if (landed?.id === id) say({ ...landed, kept }); };
  finishedAct(id, 'keep').then(() => settle(true), () => settle(false));
}

/** The name the file has on disk, once Windows says it is there. Null when it isn't, or when nothing was heard in time. */
export const onDisk = (ms = 120_000): Promise<string | null> => new Promise((done) => {
  let off = () => {};
  const timer = setTimeout(() => { off(); done(null); }, ms);
  const look = () => {
    if (!landed || landed.state === 'saving') return;
    clearTimeout(timer);
    off();
    done(landed.state === 'saved' ? landed.name : null);
  };
  off = landing.watch(look);
  look();
});

export async function watchFinished(): Promise<void> {
  const news = new (core().Channel)<{ id: number | null; name: string }>();
  news.onmessage = heardBack;
  await core().invoke('watch_finished', { news });
}
