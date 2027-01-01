import { CAPTION_IDS } from '../features/quickEditor/fx/catalog.js';
import { applyFormat, createWallState, type FormatId, type WallState } from '../features/quickEditor/formats.js';
import type { CaptionStyle, OutputAspect, QuickEditorState } from '../features/quickEditor/model.js';

/**
 * What a person has chosen for the whole app, kept in this browser. Every value here changes
 * something: a new clip, the file that comes out, or how the room looks.
 */
export const LOOKS = ['studio', 'glass', 'bold', 'daylight'] as const;
export const ACCENTS = ['violet', 'coral', 'teal', 'sky', 'sun'] as const;
export const LAYOUTS = ['blur', 'cam_top', 'corner_cam', 'gameplay'] as const satisfies readonly FormatId[];
/** The shapes, named the same wherever they are picked. */
export const SHAPES: ReadonlyArray<[Prefs['shape'], string]> = [['9:16', 'Tall 9:16'], ['1:1', 'Square 1:1'], ['16:9', 'Wide 16:9']];
export const SEE = { min: 15, max: 50, start: 30 };

export type Prefs = {
  look: (typeof LOOKS)[number];
  accent: (typeof ACCENTS)[number];
  /** How much of the clip shows through the glass, in percent. */
  see: number;
  spacing: 'roomy' | 'tight';
  motion: 'full' | 'less';
  /** What a new clip opens on: three finished versions of it, or the editor. */
  first: 'three' | 'editor';
  shape: OutputAspect;
  layout: (typeof LAYOUTS)[number];
  quiet: 'keep' | 'cut';
  caption: CaptionStyle;
  even: boolean;
  bleep: boolean;
  quality: 'best' | 'smaller';
};

export const START: Prefs = {
  look: 'studio', accent: 'violet', see: SEE.start, spacing: 'roomy', motion: 'full', first: 'three',
  shape: '9:16', layout: 'blur', quiet: 'keep', caption: 'pop', even: true, bleep: false, quality: 'best',
};

const CHOICES: { [K in keyof Prefs]?: readonly Prefs[K][] } = {
  look: LOOKS, accent: ACCENTS, spacing: ['roomy', 'tight'], motion: ['full', 'less'], first: ['three', 'editor'],
  shape: ['9:16', '1:1', '16:9'], layout: LAYOUTS, quiet: ['keep', 'cut'], caption: CAPTION_IDS, quality: ['best', 'smaller'],
};

/** Whatever was stored, as settings that work. One bad value costs only itself. */
export function readPrefs(raw: string | null): Prefs {
  let kept: unknown = null;
  try { kept = JSON.parse(raw ?? 'null'); } catch { /* Not ours to read. */ }
  if (typeof kept !== 'object' || kept === null) return START;
  const from = kept as Record<string, unknown>;
  const next: Record<string, unknown> = { ...START };
  for (const key of Object.keys(START) as Array<keyof Prefs>) {
    const value = from[key];
    if (key === 'see') { if (typeof value === 'number' && value >= SEE.min && value <= SEE.max) next.see = Math.round(value); }
    else if (key === 'even' || key === 'bleep') { if (typeof value === 'boolean') next[key] = value; }
    else if ((CHOICES[key] as readonly unknown[] | undefined)?.includes(value)) next[key] = value;
  }
  return next as Prefs;
}

/** These put the camera somewhere of its own, and only the person knows where it is. */
export const needsCamera = ({ layout }: Prefs): boolean => layout === 'cam_top' || layout === 'corner_cam';

/** A clip nobody has touched, the way this person wants to begin. */
export function startWith(prefs: Prefs, fresh: QuickEditorState): { state: QuickEditorState; wall: WallState } {
  const state: QuickEditorState = {
    ...fresh,
    aspect: prefs.shape,
    // Nothing has been framed yet, so a filled screen loses only what its shape can't show.
    gameRect: { x: 0, y: 0, w: 1, h: 1 },
    captions: { ...fresh.captions, style: prefs.caption, bleep: prefs.bleep, profanityMask: prefs.bleep || fresh.captions.profanityMask },
    audio: { ...fresh.audio, normalize: prefs.even },
  };
  const wall = { ...createWallState(state), focused: prefs.layout };
  return { state: applyFormat(state, wall, prefs.layout), wall };
}

/* ---------- Kept in the browser ---------- */

const KEY = 'tiltup.prefs.v1';
const stored = (): string | null => { try { return localStorage.getItem(KEY); } catch { return null; } };
let now = readPrefs(stored());
const watching = new Set<() => void>();

/** Puts the look on the page itself, so dialogs and the space behind the room follow it too. */
export function showPrefs(prefs: Prefs = now): void {
  const { dataset, style } = document.documentElement;
  dataset.suLook = prefs.look;
  dataset.suAccent = prefs.accent;
  dataset.suSpacing = prefs.spacing;
  dataset.motion = prefs.motion;
  style.setProperty('--su-see', `${prefs.see}%`);
}

export const getPrefs = (): Prefs => now;

/** False when this browser won't keep it: the choice still holds until the tab closes. */
export function setPrefs(change: Partial<Prefs>): boolean {
  now = { ...now, ...change };
  showPrefs();
  watching.forEach((tell) => tell());
  try { localStorage.setItem(KEY, JSON.stringify(now)); return true; } catch { return false; }
}

export function watchPrefs(tell: () => void): () => void {
  const elsewhere = (e: StorageEvent) => {
    if (e.key !== KEY && e.key !== null) return;
    now = readPrefs(stored());
    showPrefs();
    tell();
  };
  watching.add(tell);
  window.addEventListener('storage', elsewhere);
  return () => { watching.delete(tell); window.removeEventListener('storage', elsewhere); };
}
