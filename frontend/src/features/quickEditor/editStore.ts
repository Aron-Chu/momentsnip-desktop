import { isCaptionFont } from './captionFonts.js';
import { highlightOf } from './colour.js';
import { CAPTION_IDS, LOOK_IDS, TRANSITION_IDS, fxSpec } from './fx/catalog.js';
import { SOUND_IDS } from './fx/sounds.js';
import { outputBeats, safeZoneIssue, sparksOf } from './deck.js';
import { FORMATS, PLACED_MAX, SIZE_RANGE, applyFormat, createWallState, setCardSize, syncWallToState } from './formats.js';
import type { FormatId, WallState } from './formats.js';
import {
  DEFAULT_HUD_RECT,
  SPEAKER_COLORS,
  clamp,
  cloneEditorState,
  createInitialEditorState,
  normalizeRect,
  outputTimeToSourceTime,
  totalOutputDuration,
} from './model.js';
import type {
  CaptionLine,
  CaptionStyle,
  CaptionWord,
  ColorLook,
  EditorEffect,
  EffectTarget,
  EffectType,
  LayoutMode,
  NormalizedRect,
  OutputAspect,
  PadHit,
  PadKind,
  QuickEditorState,
  SfxCue,
  SfxKind,
  StickerItem,
  TimelineSegment,
  TransitionKind,
  VoiceFxId,
} from './model.js';
import { SPEED_RAMP_PRESETS } from './speedRamp.js';
import type { SpeedRampId } from './speedRamp.js';

/**
 * An edit kept through a refresh. The video is never stored, nor the decoded
 * music: only the edit's own settings, which `hadMusic` says to add again.
 */
export type SavedEdit = {
  key: string;
  savedAt: number;
  state: QuickEditorState;
  wall: SavedWall;
  hadMusic: boolean;
  /** How the page that made this edit can offer its choices again. Read by that page only, which checks it. */
  recipe?: unknown;
};

/**
 * The wall as stored. `ticked` is the pick again, written for an editor from before one pick:
 * with no ticks, that editor makes Camera on top, so a save read there still makes the card picked
 * here. This editor never reads it.
 */
export type SavedWall = WallState & { ticked: FormatId[] };

/** Saved edits older than this are dropped, unless the person asked to keep them longer. */
export const SAVED_EDIT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
export type KeepEdits = '30' | '365' | 'always';
const KEEP_EDITS = 'tiltup.keep-edits.v1';

export function keepEdits(): KeepEdits {
  try {
    const kept = localStorage.getItem(KEEP_EDITS);
    return kept === '365' || kept === 'always' ? kept : '30';
  } catch { return '30'; }
}

/** False when this browser won't remember it; nothing changes then. */
export function setKeepEdits(keep: KeepEdits): boolean {
  try {
    if (keep === '30') localStorage.removeItem(KEEP_EDITS);
    else localStorage.setItem(KEEP_EDITS, keep);
    return true;
  } catch { return false; }
}

export function keepEditsMs(keep: KeepEdits = keepEdits()): number {
  return keep === 'always' ? Number.POSITIVE_INFINITY : (SAVED_EDIT_MAX_AGE_MS / 30) * Number(keep);
}

// A new load gets its own revision cursor, even when reopening the same file.
export type EditSession = { key: string; revision: string | null };

const positiveInteger = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

/** v2 keeps the original display name, but matching requires the complete content digest. */
export function editSource(key: string) {
  try {
    const tuple: unknown = JSON.parse(key);
    if (!Array.isArray(tuple) || tuple.length !== 7) return null;
    const [version, name, size, duration, width, height, hash]: unknown[] = tuple;
    if (version !== 'v2' || typeof name !== 'string' || !name || /[\\/\x00]/.test(name) ||
        !positiveInteger(size) || !positiveInteger(width) || !positiveInteger(height) ||
        typeof duration !== 'number' || !Number.isFinite(duration) || duration <= 0 || typeof hash !== 'string' || !/^[a-f0-9]{64}$/.test(hash)) return null;
    return { name, size, duration, width, height, id: size + '-' + hash };
  } catch {
    return null;
  }
}

type Source = NonNullable<ReturnType<typeof editSource>>;

function matchesSource(source: Source, key: string): boolean {
  const other = editSource(key);
  return !!other && other.id === source.id && other.duration === source.duration &&
    other.width === source.width && other.height === source.height;
}

/**
 * v2 chains SHA-256(previous digest || next 1 MiB), starting with 32 zero bytes.
 * Fixed boundaries make it reproducible without buffering an entire video. Legacy
 * name|size|duration keys stay separate and age out under the usual retention rule.
 */
async function fileDigest(file: File, signal?: AbortSignal): Promise<string | null> {
  if (!positiveInteger(file.size)) return null;
  try {
    const subtle = globalThis.crypto?.subtle;
    if (!subtle) return null;
    const chunk = 1024 * 1024;
    const input = new Uint8Array(32 + Math.min(file.size, chunk));
    for (let offset = 0; offset < file.size; offset += chunk) {
      if (signal?.aborted) return null;
      const length = Math.min(chunk, file.size - offset);
      const bytes = await file.slice(offset, offset + length).arrayBuffer();
      if (signal?.aborted || bytes.byteLength !== length) return null;
      input.set(new Uint8Array(bytes), 32);
      const digest = await subtle.digest('SHA-256', input.subarray(0, 32 + length));
      input.set(new Uint8Array(digest));
    }
    if (signal?.aborted) return null;
    const hash = Array.from(input.subarray(0, 32), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return hash;
  } catch {
    return null;
  }
}

// A deliberate shelf choice belongs only to this File instance. Never persist a path,
// attach a record to a name alone, or re-hash the same selected video on entry.
const relinked = new WeakMap<File, { key: string; revision?: string }>();

/** Only the specific saved revision deliberately selected from the project list may resume directly. */
export function requestedEdit(file: File, key: string, revision: string): boolean {
  const choice = relinked.get(file);
  return choice?.key === key && choice.revision === revision;
}

export async function matchEditSource(file: File, key: string, signal?: AbortSignal, revision?: string): Promise<boolean> {
  relinked.delete(file);
  const source = editSource(key);
  if (!source || source.size !== file.size) return false;
  const digest = await fileDigest(file, signal);
  if (!digest || signal?.aborted || source.id !== file.size + '-' + digest) return false;
  relinked.set(file, { key, revision });
  return true;
}

/** A name for this version's own edit, beside one it can't open: "clip (this version).mp4". */
function besideKey(key: string, keys: readonly IDBValidKey[]): string {
  const [version, name, ...rest] = JSON.parse(key) as [string, string, ...unknown[]];
  const dot = name.lastIndexOf('.');
  const [stem, ext] = dot > 0 ? [name.slice(0, dot), name.slice(dot)] : [name, ''];
  for (let n = 1; ; n += 1) {
    const beside = JSON.stringify([version, `${stem} (this version${n > 1 ? ` ${n}` : ''})${ext}`, ...rest]);
    if (!keys.includes(beside)) return beside;
  }
}

/**
 * Whether this browser holds an edit of the same video that this version can't open, usually one
 * from a newer version. Such an edit is never deleted or written over; the shelf leaves it out.
 */
export async function holdsUnreadableEdit(key: string): Promise<boolean> {
  const source = editSource(key);
  if (!source) return false;
  const keys = await run('readonly', [] as IDBValidKey[], (store) => store.getAllKeys(), (req) => req ? req.result : []);
  for (const candidate of keys) {
    if (typeof candidate !== 'string' || !matchesSource(source, candidate)) continue;
    const saved = await editStore.load(candidate);
    if (saved && !restoreSavedEdit(saved, source.duration)) return true;
  }
  return false;
}

/** Why a save was turned away: another edit of this clip is kept now, the kept one was deleted, or the browser couldn't write. */
export type SaveTrouble = 'other' | 'gone' | 'browser';

/**
 * The edit kept where this one goes: under its own key, or this video's under another file name, by the same
 * rule a first save is refused by. Null for none, and undefined when any of it can't be read, which is not none.
 */
function keptInPlace(key: string): Promise<StoredEdit | null | undefined> {
  const found: StoredEdit[] = [];
  return run<StoredEdit | null | undefined>('readonly', undefined, (store) => {
    const own = store.get(key);
    own.onsuccess = () => {
      if (own.result !== undefined) { found.push(own.result as StoredEdit); return; }
      const source = editSource(key);
      if (!source) return;
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        for (const other of keys.result) {
          if (typeof other !== 'string' || !matchesSource(source, other)) continue;
          const row = store.get(other);
          row.onsuccess = () => {
            const value = row.result as StoredEdit | undefined;
            if (isObject(value) && restoreSavedEdit(value as StoredEdit, source.duration)) found.push(value as StoredEdit);
          };
        }
      };
    };
  }, () => found[0] ?? null);
}

/** Retain the existing row and revision cursor. Two matching historical projects
 * require an exact name or an explicit choice on the shelf, never a newest-wins merge. */
export async function editKey(
  file: File, duration: number, width: number, height: number, signal?: AbortSignal,
): Promise<string | null> {
  if (signal?.aborted || !Number.isFinite(duration) || duration <= 0 ||
      !positiveInteger(width) || !positiveInteger(height)) return null;
  const selected = relinked.get(file)?.key;
  if (selected) {
    const source = editSource(selected)!;
    return source.duration === duration && source.width === width && source.height === height ? selected : null;
  }
  const name = file.name.split(/[\\/]/).pop();
  if (!name || name.includes('\0')) return null;
  const hash = await fileDigest(file, signal);
  if (!hash || signal?.aborted) return null;
  const key = JSON.stringify(['v2', name, file.size, duration, width, height, hash]);
  const source = editSource(key)!;
  const keys = await run('readonly', [] as IDBValidKey[], (store) => store.getAllKeys(), (req) => req ? req.result : []);
  let match: string | null = null;
  let ambiguous = false;
  let taken = false;
  for (const candidate of keys) {
    if (signal?.aborted) return null;
    if (typeof candidate !== 'string' || !matchesSource(source, candidate)) continue;
    const saved = await editStore.load(candidate);
    if (!saved) continue;
    if (!restoreSavedEdit(saved, duration)) {
      if (candidate === key) taken = true;
      continue;
    }
    if (candidate === key) return signal?.aborted ? null : key;
    if (match) ambiguous = true;
    match = candidate;
  }
  return signal?.aborted || ambiguous ? null : match ?? (taken ? besideKey(key, keys) : key);
}

/** A copy to store: the music settings go, since the decoded music can't come back with them. */
export function toSavedEdit(key: string, state: QuickEditorState, wall: WallState, now: number, recipe?: unknown): SavedEdit {
  const copy = cloneEditorState(state);
  return {
    key,
    savedAt: now,
    state: { ...copy, audio: { ...copy.audio, music: null } },
    wall: {
      ...wall,
      sizes: { ...wall.sizes },
      hudBox: { ...wall.hudBox },
      placed: [...wall.placed],
      ticked: [wall.focused],
    },
    hadMusic: state.audio.music !== null,
    ...(recipe === undefined ? {} : { recipe }),
  };
}

export function isExpired(edit: SavedEdit, now: number, keep = keepEditsMs()): boolean {
  return !Number.isFinite(edit.savedAt) || now - edit.savedAt > keep;
}

type Loose = Record<string, unknown>;

/** Thrown inside restoreSavedEdit for a value the editor can't use; caught there. */
class Unusable extends Error {}

function need(ok: unknown): asserts ok {
  if (!ok) throw new Unusable();
}

const isObject = (v: unknown): v is Loose => typeof v === 'object' && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const absent = (v: unknown) => v === undefined || v === null;
const oneOf =
  <T extends string | number>(values: readonly T[]) =>
  (v: unknown): v is T =>
    values.includes(v as T);
const isRect = (v: unknown): v is NormalizedRect => isObject(v) && isNum(v.x) && isNum(v.y) && isNum(v.w) && isNum(v.h);

const FORMAT_IDS = FORMATS.map((f) => f.id);
const isFormat = oneOf<FormatId>(FORMAT_IDS);
const isLayout = oneOf<LayoutMode>(['stacked_cam_top', 'stacked_game_top', 'blur_fit', 'fill_crop', 'pip_corner']);
const isAspect = oneOf<OutputAspect>(['9:16', '1:1', '16:9']);
const isFps = oneOf<30 | 60>([30, 60]);
const isRamp = oneOf<SpeedRampId>(Object.keys(SPEED_RAMP_PRESETS) as SpeedRampId[]);
const isTransition = oneOf<TransitionKind>(TRANSITION_IDS);
const isEffectType = oneOf<EffectType>(['zoom_punch', 'freeze_frame', 'shake', 'flash', 'callout', 'fx']);
const isTarget = oneOf<EffectTarget>(['cam', 'game', 'both']);
const isLook = oneOf<ColorLook>(LOOK_IDS);
const isCaptionStyle = oneOf<CaptionStyle>(CAPTION_IDS);
const isSfx = oneOf<SfxKind>(SOUND_IDS);
const isVoiceFx = oneOf<VoiceFxId>(['none', 'comms_radio', 'megaphone', 'deep_bass', 'reverb']);
const isPad = oneOf<PadKind>(['zoom', 'freeze', 'boom', 'split', 'speed']);

/** A list the editor reads item by item: missing is empty, anything else must be all objects. */
function list(v: unknown): Loose[] {
  if (absent(v)) return [];
  need(Array.isArray(v) && v.every(isObject));
  return (v as Loose[]).map((item) => ({ ...item }));
}

/** A saved field, or the fresh default for one saved before the field existed. */
function field<T>(v: unknown, ok: (v: unknown) => v is T, fallback: T): T {
  if (v === undefined) return fallback;
  need(ok(v));
  return v;
}

function rect(v: unknown, fallback: NormalizedRect): NormalizedRect {
  return normalizeRect(field(v, isRect, fallback));
}

/**
 * The saved edit laid over a fresh one, so an edit saved before a field existed
 * gets that field's default. Every value the preview and export read is checked
 * against what they accept. Null when anything can't be used: start fresh instead.
 */
export function restoreSavedEdit(
  edit: SavedEdit,
  durationSeconds: number,
): { state: QuickEditorState; wall: WallState } | null {
  try {
    need(isObject(edit) && isObject(edit.state) && isObject(edit.wall));
    const saved = edit.state as Loose;
    const savedWall = edit.wall as Loose;
    const fresh = createInitialEditorState(durationSeconds);
    const end = fresh.sourceDuration + 0.01;

    // Segments: known ramps and transitions, a forward range inside the clip,
    // and ids that tell them apart. Their order is free: Pro moves them and the hook leads.
    const segments = list(saved.segments) as unknown as TimelineSegment[];
    need(segments.length > 0);
    for (const s of segments) {
      need(isStr(s.id) && s.id.length > 0);
      need(isNum(s.sourceStart) && isNum(s.sourceEnd) && s.sourceStart >= 0 && s.sourceStart < s.sourceEnd && s.sourceEnd <= end);
      need(isNum(s.speed) && s.speed > 0);
      need(absent(s.ramp) || isRamp(s.ramp));
      need(absent(s.transitionIn) || isTransition(s.transitionIn));
      s.muted = s.muted === true;
    }
    need(new Set(segments.map((s) => s.id)).size === segments.length);

    const effects = list(saved.effects) as unknown as EditorEffect[];
    for (const e of effects) {
      need(isStr(e.id) && isEffectType(e.type) && isTarget(e.target));
      need(e.type !== 'fx' || (isStr(e.fx) && !!fxSpec(e.fx)));
      need(isNum(e.start) && isNum(e.duration) && isNum(e.intensity) && e.start >= 0 && e.duration >= 0);
      need(absent(e.label) || isStr(e.label));
    }

    // One that may not be a picture stays too. Only drawing it tells, and then the person is asked about it.
    const stickers = list(saved.stickers) as unknown as StickerItem[];
    for (const s of stickers) {
      need(isStr(s.id) && isStr(s.name) && isStr(s.dataUrl));
      need([s.x, s.y, s.scale, s.start, s.end].every(isNum));
    }

    const captions = isObject(saved.captions) ? saved.captions : (need(saved.captions === undefined), {} as Loose);
    const lines = list(captions.lines) as unknown as CaptionLine[];
    for (const l of lines) {
      need(isStr(l.id) && isStr(l.text) && isNum(l.start) && isNum(l.end) && l.start <= l.end);
      need(absent(l.speaker) || (Number.isInteger(l.speaker) && l.speaker! >= 0 && l.speaker! < SPEAKER_COLORS.length));
      if (absent(l.words)) {
        l.words = undefined;
      } else {
        const words = list(l.words) as unknown as CaptionWord[];
        need(words.every((w) => isStr(w.text) && isNum(w.start) && isNum(w.end)));
        l.words = words;
      }
    }

    const audio = isObject(saved.audio) ? saved.audio : (need(saved.audio === undefined), {} as Loose);
    const sfxCues = list(audio.sfxCues) as unknown as SfxCue[];
    need(sfxCues.every((c) => isStr(c.id) && isSfx(c.kind) && isNum(c.time) && isNum(c.volume)));

    const padHits = list(saved.padHits) as unknown as PadHit[];
    const strings = (v: unknown) => (absent(v) ? [] : (need(Array.isArray(v) && v.every(isStr)), [...(v as string[])]));
    for (const h of padHits) {
      need(isStr(h.id) && isPad(h.pad) && (absent(h.segmentId) || isStr(h.segmentId)));
      h.effectIds = strings(h.effectIds);
      h.sfxIds = strings(h.sfxIds);
      h.segmentId = h.segmentId ?? null;
    }

    const adjust = isObject(saved.adjust) ? saved.adjust : (need(saved.adjust === undefined), {} as Loose);
    const picture = { ...fresh.adjust };
    for (const k of Object.keys(picture) as Array<keyof typeof picture>) picture[k] = field(adjust[k], isNum, picture[k]);

    const selected = saved.selectedSegmentId;
    const state: QuickEditorState = {
      sourceDuration: fresh.sourceDuration,
      aspect: field(saved.aspect, isAspect, fresh.aspect),
      fps: field(saved.fps, isFps, fresh.fps),
      layoutMode: field(saved.layoutMode, isLayout, fresh.layoutMode),
      camRect: rect(saved.camRect, fresh.camRect),
      gameRect: rect(saved.gameRect, fresh.gameRect),
      hudRect: absent(saved.hudRect) ? null : rect(saved.hudRect, DEFAULT_HUD_RECT),
      camSplitRatio: clamp(field(saved.camSplitRatio, isNum, fresh.camSplitRatio), SIZE_RANGE.split.min, SIZE_RANGE.split.max),
      pipScale: clamp(field(saved.pipScale, isNum, fresh.pipScale), SIZE_RANGE.pip.min, SIZE_RANGE.pip.max),
      segments,
      effects,
      stickers,
      colorLook: field(saved.colorLook, isLook, fresh.colorLook),
      adjust: picture,
      captions: {
        enabled: field(captions.enabled, (v): v is boolean => typeof v === 'boolean', fresh.captions.enabled),
        style: field(captions.style, isCaptionStyle, fresh.captions.style),
        lines,
        profanityMask: field(captions.profanityMask, (v): v is boolean => typeof v === 'boolean', fresh.captions.profanityMask),
        bleep: field(captions.bleep, (v): v is boolean => typeof v === 'boolean', fresh.captions.bleep),
        font: field(captions.font, isCaptionFont, fresh.captions.font),
        fontSize: field(captions.fontSize, (v): v is number => isNum(v) && v > 0, fresh.captions.fontSize),
        highlightColor: highlightOf(isStr(captions.highlightColor) ? captions.highlightColor : undefined),
        yRatio: field(captions.yRatio, isNum, fresh.captions.yRatio),
      },
      audio: {
        masterVolume: field(audio.masterVolume, (v): v is number => isNum(v) && v >= 0, fresh.audio.masterVolume),
        voiceBoost: field(audio.voiceBoost, (v): v is boolean => typeof v === 'boolean', fresh.audio.voiceBoost),
        autoDuckSfx: field(audio.autoDuckSfx, (v): v is boolean => typeof v === 'boolean', fresh.audio.autoDuckSfx),
        sfxCues,
        normalize: field(audio.normalize, (v): v is boolean => typeof v === 'boolean', fresh.audio.normalize),
        voiceFx: field(audio.voiceFx, isVoiceFx, fresh.audio.voiceFx),
        music: null,
      },
      hookHeadline: field(saved.hookHeadline, isStr, fresh.hookHeadline),
      selectedSegmentId: segments.some((s) => s.id === selected) ? (selected as string) : segments[0].id,
      padHits,
      chatBurstAt: null, // Retire the old preview-only demo on restore, too.
    };

    const base = createWallState(state);
    // Ticks (ticked, hiddenTicks) are not read: the picked card is the clip. See SavedWall.
    // Every card's size within its range, not only the focused one's.
    let wall: WallState = {
      focused: isFormat(savedWall.focused) ? savedWall.focused : base.focused,
      sizes: {},
      hudBox: rect(savedWall.hudBox, base.hudBox),
      // An edit saved before boxes were confirmed has none, so its camera box is asked about once.
      placed: Array.isArray(savedWall.placed) ? savedWall.placed.filter(isStr).slice(-PLACED_MAX) : [],
      hasCam: false,
    };
    if (isObject(savedWall.sizes)) {
      for (const id of FORMAT_IDS) {
        const value = savedWall.sizes[id];
        if (isNum(value)) wall = setCardSize(wall, id, value);
      }
    }
    // The pressed card is the one the edit shows, as everywhere else.
    wall = syncWallToState(wall, state);

    // A backstop: what the page works out from the edit on every render must not throw.
    const total = totalOutputDuration(state);
    need(isNum(total) && total > 0);
    for (const t of [0, total / 2, total]) outputTimeToSourceTime(state, t);
    safeZoneIssue(state, 'tiktok');
    sparksOf(state);
    outputBeats(state, [0]);
    for (const id of FORMAT_IDS) totalOutputDuration(applyFormat(state, wall, id));

    return { state: cloneEditorState(state), wall };
  } catch {
    return null;
  }
}

/** Every id in the edit, so new ones made after a pick-up never repeat them. */
export function idsOf(state: QuickEditorState): string[] {
  return [
    ...state.segments.map((s) => s.id),
    ...state.effects.map((e) => e.id),
    ...state.stickers.map((s) => s.id),
    ...state.captions.lines.map((l) => l.id),
    ...state.audio.sfxCues.map((c) => c.id),
    ...state.padHits.map((h) => h.id),
  ];
}

/* ---------- IndexedDB ---------- */

/** The Windows app keeps the older name, so edits people already saved there still open. */
const DB_NAME = import.meta.env?.MODE === 'desktop' ? 'replayforge-clip-deck' : 'tiltup-edits';
const STORE = 'edits';

let opening: Promise<IDBDatabase | null> | null = null;
/** The open database, so a save made as the page goes away starts at once, not a tick later. */
let connection: IDBDatabase | null = null;

function openDb(): Promise<IDBDatabase | null> {
  if (opening) return opening;
  const attempt = new Promise<IDBDatabase | null>((resolve) => {
    // Reading indexedDB itself throws when the browser blocks site data.
    try {
      if (typeof indexedDB === 'undefined' || !indexedDB) {
        resolve(null);
        return;
      }
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => {
          db.close();
          opening = null;
          connection = null;
        };
        // The browser closed it (site data cleared, an I/O error): the next call opens again.
        db.onclose = () => {
          opening = null;
          connection = null;
        };
        connection = db;
        resolve(db);
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
  opening = attempt;
  // A failed open is tried again next time, not remembered.
  void attempt.then((db) => {
    if (!db && opening === attempt) opening = null;
  });
  return attempt;
}

/** Single requests can commit immediately. Multi-request operations return void. */
function run<T>(
  mode: IDBTransactionMode,
  fallback: T,
  use: (store: IDBObjectStore) => IDBRequest | void,
  read: (request: IDBRequest | void) => T,
): Promise<T> {
  if (connection) return runOn(connection, mode, fallback, use, read);
  return openDb().then((db) => (db ? runOn(db, mode, fallback, use, read) : fallback));
}

function runOn<T>(
  db: IDBDatabase,
  mode: IDBTransactionMode,
  fallback: T,
  use: (store: IDBObjectStore) => IDBRequest | void,
  read: (request: IDBRequest | void) => T,
): Promise<T> {
  return new Promise<T>((resolve) => {
    try {
      const tx = db.transaction(STORE, mode);
      const request = use(tx.objectStore(STORE));
      // A cursor or conditional write needs to enqueue more requests.
      if (request && typeof tx.commit === 'function') tx.commit();
      tx.oncomplete = () => {
        try {
          resolve(read(request));
        } catch {
          resolve(fallback);
        }
      };
      tx.onerror = () => resolve(fallback);
      tx.onabort = () => resolve(fallback);
    } catch {
      resolve(fallback);
    }
  });
}

/**
 * IndexedDB serializes readwrite transactions on this store across tabs. Compare
 * inside the transaction and advance only after commit. A stale tab keeps its old
 * revision so even repeated autosaves cannot replace a newer edit or revive a deletion.
 */
function write(session: EditSession, edit: SavedEdit | null): Promise<boolean> {
  let matched = false;
  let next: string | null = null;
  return run('readwrite', false, (store) => {
    const apply = () => {
      try {
        if (edit) {
          next = crypto.randomUUID();
          store.put({ ...edit, revision: next });
        } else {
          store.delete(session.key);
        }
        matched = true;
      } catch {
        // Quota, structured clone or unavailable randomness. Never advance the cursor.
        store.transaction.abort();
      }
    };
    // Two tabs can open different filenames before either has saved. Check aliases
    // under the same write lock as the first insert. Subsequent saves use the revision.
    const source = edit && session.revision === null ? editSource(session.key) : null;
    if (source) {
      const keys = store.getAllKeys();
      keys.onsuccess = () => {
        const others = keys.result.filter((key) => typeof key === 'string' && matchesSource(source, key));
        if (others.length === 0) { apply(); return; }
        // An edit this version can't open isn't a rival: ours goes beside it, under its own key.
        let left = others.length;
        for (const other of others) {
          const row = store.get(other);
          row.onsuccess = () => {
            const value = row.result as StoredEdit | undefined;
            if (other !== session.key && isObject(value) && !restoreSavedEdit(value as StoredEdit, source.duration)) left -= 1;
            if (left === 0 && other === others[others.length - 1]) apply();
          };
        }
      };
      return;
    }
    const check = store.get(session.key);
    check.onsuccess = () => {
      const current = check.result;
      if (session.revision === null ? current === undefined : current?.revision === session.revision) apply();
    };
  }, () => {
    if (matched) {
      if (!edit) forgetSteps();
      session.revision = next;
    }
    return matched;
  });
}

/**
 * Explicit action on the private beta welcome screen. A single transaction clears
 * every edit (including expired and legacy records) without touching other stores.
 * Existing revision cursors fail their next write when the record is absent.
 */
export async function clearSavedEdits(): Promise<boolean> {
  const cleared = await run('readwrite', false, (store) => store.clear(), () => { forgetSteps(); return true; });
  if (cleared && typeof window !== 'undefined') window.dispatchEvent(new Event('tiltup:edits-cleared'));
  return cleared;
}

export type StoredEdit = SavedEdit & { revision: string };

export type EditSummary = Pick<StoredEdit, 'key' | 'revision' | 'savedAt'> & {
  name: string;
  sourceId: string;
  aspect: OutputAspect;
  duration: number;
  cuts: number;
};

/** An edit as it opens, with the size of its video. */
export type OpenedEdit = { key: string; state: QuickEditorState; wall: WallState; hadMusic: boolean; size: { w: number; h: number } };

/**
 * null means storage failed. An empty list means storage works but has no usable edits.
 * `look` reads something off each edit while it is open here, so no list has to keep them all.
 */
export async function listEdits(): Promise<EditSummary[] | null>;
export async function listEdits<T>(look: (edit: OpenedEdit) => T): Promise<Array<EditSummary & { look: T }> | null>;
export async function listEdits<T>(look?: (edit: OpenedEdit) => T): Promise<Array<EditSummary & { look?: T }> | null> {
  const now = Date.now();
  const edits: Array<EditSummary & { look?: T }> = [];
  // Keep one timeline at a time. Storing the whole record here retains every
  // project's embedded sticker data until the last row has been read.
  return run('readwrite', null, (store) => {
    const cursor = store.openCursor();
    cursor.onsuccess = () => {
      const row = cursor.result;
      if (!row) return;
      const value = row.value as StoredEdit;
      if (!isObject(value) || isExpired(value, now)) row.delete();
      else if (typeof value.key === 'string' && typeof value.revision === 'string' && value.revision) {
        const source = editSource(value.key);
          const restored = source && restoreSavedEdit(value, source.duration);
          if (source && restored) {
            const { state } = restored;
            edits.push({
              key: value.key, revision: value.revision, savedAt: value.savedAt,
              name: source.name, sourceId: source.id, aspect: state.aspect,
              duration: totalOutputDuration(state), cuts: state.segments.length,
              ...(look ? { look: look({ key: value.key, ...restored, hadMusic: value.hadMusic === true, size: { w: source.width, h: source.height } }) } : {}),
            });
          }
      }
      row.continue();
    };
  }, () => edits.sort((a, b) => b.savedAt - a.savedAt));
}

/** One edit before and after a change made to many. `before` is what was stored, whole. */
export type EditStep = { key: string; before: StoredEdit; revision: string };

/**
 * Changes many saved edits as one: all of it is stored, or none of it is. `next` is given each edit as
 * stored and returns what takes its place, or null to leave it. null comes back when nothing could be stored.
 * The browser runs these one after another, so a step taken right after another one sees what that one did.
 */
export async function changeEdits(keys: readonly string[], next: (edit: StoredEdit) => SavedEdit | null): Promise<EditStep[] | null> {
  const steps: EditStep[] = [];
  return run('readwrite', null as EditStep[] | null, (store) => {
    for (const key of new Set(keys)) {
      const request = store.get(key);
      request.onsuccess = () => {
        try {
          const before = request.result as StoredEdit | undefined;
          if (!isObject(before) || typeof before.revision !== 'string' || isExpired(before, Date.now())) return;
          const edit = next(before);
          if (!edit) return;
          const revision = crypto.randomUUID();
          store.put({ ...edit, key, revision });
          steps.push({ key, before, revision });
        } catch {
          store.transaction.abort();
        }
      };
    }
  }, () => steps);
}

/**
 * Puts back what `changeEdits` changed, as one, and says which. An edit changed again since then stays as it
 * is now. What comes back is the very version from before, so the change before that one can be undone too.
 */
export async function undoEdits(steps: readonly EditStep[]): Promise<string[] | null> {
  const back: string[] = [];
  return run('readwrite', null as string[] | null, (store) => {
    for (const { key, before, revision } of steps) {
      const request = store.get(key);
      request.onsuccess = () => {
        if ((request.result as StoredEdit | undefined)?.revision !== revision) return;
        store.put(before);
        back.push(key);
      };
    }
  }, () => back);
}

/** Every edit exactly as it is stored, for a copy the person keeps. null when this browser won't show them. */
export async function storedEdits(): Promise<StoredEdit[] | null> {
  const now = Date.now();
  return run('readonly', null as StoredEdit[] | null, (store) => store.getAll(), (request) => (request ? (request.result as StoredEdit[]) : [])
    .filter((edit) => isObject(edit) && isStr(edit.key) && editSource(edit.key) !== null && !isExpired(edit, now)));
}

/**
 * Puts edits from a copy beside the ones here, all of them or none, and says which went in. An edit of a video
 * that already has one here is left out, whatever its name: what is here is never written over.
 */
export async function bringBackEdits(edits: readonly SavedEdit[]): Promise<string[] | null> {
  const added: string[] = [];
  return run('readwrite', null as string[] | null, (store) => {
    const all = store.getAllKeys();
    all.onsuccess = () => {
      const here = all.result.filter(isStr);
      try {
        for (const edit of edits) {
          const source = editSource(edit.key);
          if (!source || here.some((key) => matchesSource(source, key))) continue;
          store.put({ ...edit, revision: crypto.randomUUID() });
          here.push(edit.key);
          added.push(edit.key);
        }
      } catch {
        store.transaction.abort();
      }
    };
  }, () => added);
}

export const editStore = {
  load(key: string): Promise<(SavedEdit & { revision: string }) | null> {
    return run(
      'readonly',
      null,
      (store) => store.get(key),
      (request) => {
        const value = request ? (request.result as unknown) : null;
        return isObject(value) && value.key === key && typeof value.revision === 'string' &&
          !isExpired(value as SavedEdit, Date.now())
          ? (value as SavedEdit & { revision: string })
          : null;
      },
    );
  },
  save(session: EditSession, edit: SavedEdit): Promise<boolean> {
    return edit.key === session.key ? write(session, edit) : Promise.resolve(false);
  },
  /** Why the last save of this session was turned away. */
  async trouble(session: EditSession): Promise<SaveTrouble> {
    const kept = await keptInPlace(session.key);
    if (kept === undefined) return 'browser';
    if (kept === null) return session.revision === null ? 'browser' : 'gone';
    return kept.key === session.key && kept.revision === session.revision ? 'browser' : 'other';
  },
  /**
   * Where a save goes to replace the edit kept now; null when that can't be read. Read it before asking the
   * person, never after: a save there is refused once that edit has changed, so their yes covers only what
   * was there when they were asked. Nothing is written here.
   */
  async takeOver(session: EditSession): Promise<EditSession | null> {
    const kept = await keptInPlace(session.key);
    if (kept === undefined) return null;
    return kept ? { key: kept.key, revision: kept.revision } : { key: session.key, revision: null };
  },
  async remove(session: EditSession): Promise<boolean> {
    const removed = await write(session, null);
    if (removed && typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('tiltup:edit-removed', { detail: session.key }));
    return removed;
  },
  async dropExpired(now: number): Promise<void> {
    await run(
      'readwrite',
      undefined,
      (store) => {
        const cursor = store.openCursor();
        cursor.onsuccess = () => {
          const at = cursor.result;
          if (!at) return;
          if (!isObject(at.value) || isExpired(at.value as SavedEdit, now)) at.delete();
          at.continue();
        };
      },
      () => undefined,
    );
  },
};

// A single optional checkpoint, keyed by the random revision already committed
// to IndexedDB. No file name, content digest, prompt, video, sticker or music.
const preference = 'tiltup.undo.enabled';
const checkpoint = 'tiltup.undo.v1';
const limit = 10;
const maxChars = 128 * 1024;

export function recoveryEnabled(): boolean {
  try { return sessionStorage.getItem(preference) === 'yes'; } catch { return false; }
}

export function setRecovery(enabled: boolean): boolean {
  try {
    if (enabled) sessionStorage.setItem(preference, 'yes');
    else {
      sessionStorage.removeItem(checkpoint);
      sessionStorage.removeItem(preference);
    }
    return true;
  } catch { return false; }
}

function forgetSteps() {
  try { sessionStorage.removeItem(checkpoint); } catch { /* unavailable */ }
}

function eligible(state: QuickEditorState) {
  return state.stickers.length === 0 && !state.audio.music && state.chatBurstAt === null;
}

export function leaveProject(revision: string, past: QuickEditorState[]) {
  if (!recoveryEnabled()) return;
  try {
    sessionStorage.removeItem(checkpoint);
    const steps: QuickEditorState[] = [];
    for (const step of past.slice(-limit).reverse()) {
      // Never jump over an edit we can't faithfully reconstruct.
      if (!eligible(step)) break;
      steps.unshift(step);
      if (JSON.stringify(steps).length > maxChars - 128) { steps.shift(); break; }
    }
    if (steps.length) sessionStorage.setItem(checkpoint, JSON.stringify({ revision, steps }));
  } catch { /* Session storage can be refused independently of the project save. */ }
}

export function recoverSteps(saved: SavedEdit & { revision: string }, duration: number): QuickEditorState[] {
  if (!recoveryEnabled()) return [];
  try {
    const raw = sessionStorage.getItem(checkpoint);
    if (!raw || raw.length > maxChars) return [];
    const { revision, steps } = JSON.parse(raw);
    if (revision !== saved.revision || !Array.isArray(steps) || steps.length > limit) return [];
    const restored = [];
    for (const state of steps) {
      if (!eligible(state) || state.sourceDuration !== saved.state.sourceDuration) return [];
      const step = restoreSavedEdit({ ...saved, state }, duration);
      if (!step) return [];
      restored.push(step.state);
    }
    return restored;
  } catch { return []; }
}
