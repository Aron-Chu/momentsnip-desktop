import { DEFAULT_HUD_RECT, clamp, getOutputDimensions, isStackedLayout } from './model.js';
import type { LayoutMode, NormalizedRect, QuickEditorState } from './model.js';

export type FormatId = 'cam_top' | 'cam_below' | 'cam_hud' | 'corner_cam' | 'blur' | 'gameplay';

export type FormatSize = 'split' | 'pip';

/** The wall's cards, in wall order. */
export const FORMATS: ReadonlyArray<{
  id: FormatId;
  name: string;
  slug: string;
  needsCam: boolean;
  size: FormatSize | null;
}> = [
  { id: 'cam_top', name: 'Camera on top', slug: 'cam-top', needsCam: true, size: 'split' },
  { id: 'cam_below', name: 'Camera below', slug: 'cam-below', needsCam: true, size: 'split' },
  { id: 'cam_hud', name: 'Camera + HUD', slug: 'cam-hud', needsCam: true, size: 'split' },
  { id: 'corner_cam', name: 'Corner camera', slug: 'corner-cam', needsCam: true, size: 'pip' },
  { id: 'blur', name: 'Whole picture', slug: 'whole', needsCam: false, size: null },
  { id: 'gameplay', name: 'Crop to fill', slug: 'crop', needsCam: false, size: null },
];

/** Stacked cam share and corner cam width; the renderer clamps to the same ranges. */
export const SIZE_RANGE = {
  split: { min: 0.2, max: 0.6, start: 0.36 },
  pip: { min: 0.18, max: 0.5, start: 0.3 },
};

const LAYOUT: Record<FormatId, LayoutMode> = {
  cam_top: 'stacked_cam_top',
  cam_below: 'stacked_game_top',
  cam_hud: 'stacked_cam_top',
  corner_cam: 'pip_corner',
  blur: 'blur_fit',
  gameplay: 'fill_crop',
};

/**
 * The picked card, which is the clip Make makes, a cam size per card and the
 * shared HUD box. Nothing here finds a camera, so the boxes the creator has
 * placed are remembered: hasCam says the edit's camera box is one of them.
 */
export type WallState = {
  focused: FormatId;
  sizes: Partial<Record<FormatId, number>>;
  hudBox: NormalizedRect;
  /** Every box placed so far, by position, so undo goes back to a box already placed. */
  placed: string[];
  hasCam: boolean;
};

function formatOf(id: FormatId) {
  return FORMATS.find((f) => f.id === id)!;
}

/** A layout's name in Pro: the name of the card that makes it, so both views call it the same thing. */
export function layoutName(mode: LayoutMode): string {
  const card = FORMATS.find((f) => f.id !== 'cam_hud' && LAYOUT[f.id] === mode);
  return card ? card.name : mode;
}

/** A new clip starts on the whole picture, with no camera placed. */
export function createWallState(state: QuickEditorState): WallState {
  return {
    focused: 'blur',
    sizes: {},
    hudBox: { ...(state.hudRect ?? DEFAULT_HUD_RECT) },
    placed: [],
    hasCam: false,
  };
}

/** A box a layout needs the creator to place: the editor finds neither. */
export type PlacedBox = 'camera' | 'hud';

/** Enough for every box one sitting tries; the oldest go first. */
export const PLACED_MAX = 40;

const boxKey = (box: PlacedBox, r: NormalizedRect) =>
  `${box}:${[r.x, r.y, r.w, r.h].map((v) => Math.round(v * 1000)).join(',')}`;

/** The boxes the edit's layout draws from. The corner and the crop layouts draw no HUD. */
function boxesShown(state: QuickEditorState): Array<[PlacedBox, NormalizedRect]> {
  const stacked = isStackedLayout(state.layoutMode);
  const boxes: Array<[PlacedBox, NormalizedRect]> = [];
  if (stacked || state.layoutMode === 'pip_corner') boxes.push(['camera', state.camRect]);
  if (stacked && state.hudRect) boxes.push(['hud', state.hudRect]);
  return boxes;
}

/** The boxes on show that the creator has neither placed nor said are right. */
export function boxesToPlace(state: QuickEditorState, wall: WallState): PlacedBox[] {
  return boxesShown(state)
    .filter(([box, rect]) => !wall.placed.includes(boxKey(box, rect)))
    .map(([box]) => box);
}

/** Where the creator's camera and HUD are on this clip, or null for a box never placed. */
export type PlacedBoxes = { camera: NormalizedRect | null; hud: NormalizedRect | null };

export function placedBoxes(state: QuickEditorState, wall: WallState): PlacedBoxes {
  const known = (box: PlacedBox, r: NormalizedRect) => (wall.placed.includes(boxKey(box, r)) ? r : null);
  // A layout with no HUD drops its box from the edit, so the wall's copy stands in.
  return { camera: known('camera', state.camRect), hud: known('hud', state.hudRect ?? wall.hudBox) };
}

/** Those boxes in words: “camera box”, “HUD box” or “camera and HUD boxes”. */
export const boxWords = (boxes: readonly PlacedBox[]): string =>
  boxes.length === 2 ? 'camera and HUD boxes' : boxes[0] === 'hud' ? 'HUD box' : 'camera box';

/** The creator placed these boxes, or said they are right: one box, or every one on show. */
export function confirmBoxes(wall: WallState, state: QuickEditorState, only?: PlacedBox): WallState {
  const keys = boxesShown(state)
    .filter(([box]) => !only || box === only)
    .map(([box, rect]) => boxKey(box, rect))
    .filter((key) => !wall.placed.includes(key));
  const next = keys.length ? { ...wall, placed: [...wall.placed, ...keys].slice(-PLACED_MAX) } : wall;
  const hasCam = next.placed.includes(boxKey('camera', state.camRect));
  return hasCam === next.hasCam ? next : { ...next, hasCam };
}

/** What each card asks for, or takes away, in a few words under its name. */
export function cardNeed(id: FormatId, state: QuickEditorState, wall: WallState, sourceAspect: number): string {
  if (id === 'blur') return 'Nothing cut off';
  if (id === 'gameplay') {
    const { width, height } = getOutputDimensions(state.aspect);
    const spare = sourceAspect / (width / height) - 1;
    return Math.abs(spare) < 0.01 ? 'Nothing cut off' : spare > 0 ? 'Sides cut off' : 'Top and bottom cut off';
  }
  const missing = boxesToPlace(applyFormat(state, wall, id), wall);
  if (missing.length === 2) return 'Needs camera and HUD boxes';
  if (missing.length === 1) return missing[0] === 'hud' ? 'Needs a HUD box' : 'Needs a camera box';
  return id === 'cam_hud' ? 'Both boxes placed' : 'Camera placed';
}

/**
 * Moves the focus. Change it before the state is re-read: wallFromState reads
 * the focused card's size, so the card being left keeps its own.
 */
export function focusCard(wall: WallState, id: FormatId): WallState {
  return wall.focused === id ? wall : { ...wall, focused: id };
}

/** The one shared edit drawn as one card. */
export function applyFormat(state: QuickEditorState, wall: WallState, id: FormatId): QuickEditorState {
  const size = formatOf(id).size;
  const next: QuickEditorState = {
    ...state,
    layoutMode: LAYOUT[id],
    hudRect: id === 'cam_hud' ? { ...wall.hudBox } : null,
  };
  if (size === 'split') next.camSplitRatio = wall.sizes[id] ?? SIZE_RANGE.split.start;
  if (size === 'pip') next.pipScale = wall.sizes[id] ?? SIZE_RANGE.pip.start;
  return next;
}

/** Reads the focused card's size, and on cam_hud its HUD box, back after a Pro or crop edit. */
export function wallFromState(wall: WallState, state: QuickEditorState): WallState {
  const size = formatOf(wall.focused).size;
  let next = wall;
  if (size === 'split') next = setCardSize(next, wall.focused, state.camSplitRatio);
  if (size === 'pip') next = setCardSize(next, wall.focused, state.pipScale);
  if (wall.focused === 'cam_hud' && state.hudRect) next = { ...next, hudBox: { ...state.hudRect } };
  return next;
}

/**
 * The card whose layout the edit holds, or null for a Pro layout no card makes
 * (Cam below with a HUD strip). The other layouts draw no HUD, so their HUD box
 * does not change which card they are.
 */
export function formatOfState(state: QuickEditorState): FormatId | null {
  switch (state.layoutMode) {
    case 'stacked_cam_top':
      return state.hudRect ? 'cam_hud' : 'cam_top';
    case 'stacked_game_top':
      return state.hudRect ? null : 'cam_below';
    case 'pip_corner':
      return 'corner_cam';
    case 'blur_fit':
      return 'blur';
    case 'fill_crop':
      return 'gameplay';
    default:
      return null;
  }
}

function sameWall(a: WallState, b: WallState): boolean {
  return (
    a.focused === b.focused &&
    a.hasCam === b.hasCam &&
    a.placed === b.placed &&
    FORMATS.every((f) => a.sizes[f.id] === b.sizes[f.id]) &&
    a.hudBox.x === b.hudBox.x &&
    a.hudBox.y === b.hudBox.y &&
    a.hudBox.w === b.hudBox.w &&
    a.hudBox.h === b.hudBox.h
  );
}

/**
 * Brings the wall back to the edit after any change to it (an edit, undo, redo,
 * a template, a Pro layout): the card the edit shows is the focused one, its size
 * is read, and hasCam says whether the edit's camera box is one that was placed.
 * Other cards keep their sizes. A Pro layout no card makes leaves the focus
 * alone and gives only a placed HUD box. Unchanged gives the same object.
 */
export function syncWallToState(wall: WallState, state: QuickEditorState): WallState {
  const id = formatOfState(state);
  let next = id === null ? wall : wallFromState(focusCard(wall, id), state);
  const hasCam = next.placed.includes(boxKey('camera', state.camRect));
  if (hasCam !== next.hasCam) next = { ...next, hasCam };
  // Camera below with a HUD strip is no card, but a HUD box placed there is still the one to remember.
  if (id === null && state.hudRect && next.placed.includes(boxKey('hud', state.hudRect)))
    next = { ...next, hudBox: { ...state.hudRect } };
  return sameWall(wall, next) ? wall : next;
}

/**
 * The next clip with the last clip's look: shape, layout, crops, colour and how captions
 * look. Its own cuts, words, sound and effects are left alone, and a carried camera or HUD
 * box still has to be placed, since the next clip may frame them somewhere else.
 */
export function carryLook(last: QuickEditorState, next: QuickEditorState): QuickEditorState {
  const { style, font, fontSize, yRatio, highlightColor } = last.captions;
  return {
    ...next,
    aspect: last.aspect,
    layoutMode: last.layoutMode,
    camRect: { ...last.camRect },
    gameRect: { ...last.gameRect },
    hudRect: last.hudRect ? { ...last.hudRect } : null,
    camSplitRatio: last.camSplitRatio,
    pipScale: last.pipScale,
    colorLook: last.colorLook,
    adjust: { ...last.adjust },
    captions: { ...next.captions, style, font, fontSize, yRatio, highlightColor },
  };
}

/**
 * A Pro layout change: the card it lands on keeps its own saved size, rather
 * than taking the size of the card being left. A card never sized takes the
 * size on show; a layout no card makes is returned as it is.
 */
export function withCardSize(state: QuickEditorState, sizes: WallState['sizes']): QuickEditorState {
  const id = formatOfState(state);
  const saved = id === null ? undefined : sizes[id];
  if (id === null || saved === undefined) return state;
  const size = formatOf(id).size;
  if (size === 'split') return { ...state, camSplitRatio: saved };
  if (size === 'pip') return { ...state, pipScale: saved };
  return state;
}

export function setCardSize(wall: WallState, id: FormatId, value: number): WallState {
  const size = formatOf(id).size;
  if (!size) return wall;
  const range = SIZE_RANGE[size];
  return { ...wall, sizes: { ...wall.sizes, [id]: clamp(value, range.min, range.max) } };
}

const LAYOUT_SLUGS = FORMATS.map((f) => f.slug).join('|');
const OWN_ENDING = new RegExp(`^(.+?)(?:(?:-(?:${LAYOUT_SLUGS})(?:-captioned)?(?:-small)?|-edit(?:-captioned-small|-captioned|-small))(?: ?\\(\\d+\\))?)+$`);
/** What the clip is called, without the endings Tiltup gives a video it saved, so opening one again doesn't add them twice. */
export const clipName = (fileName: string): string => fileName.replace(/\.[^.]+$/, '').replace(OWN_ENDING, '$1');

/** The file name says the format, and says captioned only when captions are burned in. */
export function exportFileName(sourceBase: string, id: FormatId, captioned: boolean, smaller = false): string {
  return `${sourceBase}-${formatOf(id).slug}${captioned ? '-captioned' : ''}${smaller ? '-small' : ''}.mp4`;
}
