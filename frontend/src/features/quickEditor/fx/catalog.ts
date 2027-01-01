/**
 * Every effect, transition, colour look and caption style Tiltup has, as plain data. The saved-edit
 * check, templates, the library and typed requests all read these lists, so a new entry is added here
 * and drawn in draw.ts or transitions.ts. All of it is Tiltup's own: drawn in code, no footage, fonts
 * or presets from another product.
 */

export type FxGroup = 'Motion' | 'Focus' | 'Light' | 'Glitch' | 'Color' | 'Film' | 'Split' | 'Overlay' | 'Text';

export type FxSpec = {
  id: string;
  name: string;
  group: FxGroup;
  /** What it does, for search and for the card. */
  blurb: string;
  seconds: number;
  /** 0 to 1. */
  amount: number;
  /** The words it starts with; only text effects have any. */
  label?: string;
  /** Counts towards the one-flash-a-second limit. */
  flashes?: true;
};

const fx = (
  group: FxGroup, id: string, name: string, blurb: string, seconds: number, amount = 0.6, extra: Partial<FxSpec> = {},
): FxSpec => ({ id, name, group, blurb, seconds, amount, ...extra });

export const FX: readonly FxSpec[] = [
  fx('Motion', 'push_in', 'Slow push', 'Moves in steadily', 2.5, 0.5),
  fx('Motion', 'pull_out', 'Slow pull', 'Starts close and eases back', 2.5, 0.5),
  fx('Motion', 'crash_zoom', 'Crash zoom', 'Rushes in with a blur, then holds', 0.9, 0.7),
  fx('Motion', 'pulse', 'Pulse', 'Small zoom twice a second', 2, 0.4),
  fx('Motion', 'heartbeat', 'Heartbeat', 'Two bumps and a rest', 2, 0.6),
  fx('Motion', 'bounce', 'Bounce', 'Drops in and settles', 0.8),
  fx('Motion', 'sway', 'Sway', 'Rocks gently from side to side', 3, 0.5),
  fx('Motion', 'tilt_snap', 'Tilt snap', 'Tips over and snaps straight', 0.6),
  fx('Motion', 'spin_in', 'Spin in', 'Turns into place', 0.7),
  fx('Motion', 'drift', 'Drift', 'Slides slowly across', 3, 0.5),
  fx('Motion', 'handheld', 'Handheld', 'A soft camera wobble', 3, 0.5),
  fx('Motion', 'quake', 'Quake', 'Heavy shaking that dies down', 0.9, 0.7),
  fx('Motion', 'jolt', 'Jolt', 'Jumps up and lands', 0.5),
  fx('Motion', 'smear', 'Side smear', 'Rushes in from the side', 0.5),

  fx('Focus', 'blur_in', 'Come into focus', 'Starts blurred and sharpens', 1),
  fx('Focus', 'blur_out', 'Lose focus', 'Ends in a blur', 1),
  fx('Focus', 'soft_edges', 'Soft edges', 'Sharp in the middle, soft around it', 2.5),
  fx('Focus', 'tilt_shift', 'Miniature', 'Blurs the top and bottom like a model set', 3),
  fx('Focus', 'spotlight', 'Spotlight', 'Dims everything but the middle', 2, 0.7),
  fx('Focus', 'magnify', 'Magnifier', 'Enlarges a circle in the middle', 2),
  fx('Focus', 'zoom_blur', 'Zoom blur', 'Streaks out from the middle', 0.7),
  fx('Focus', 'dream', 'Daydream', 'A hazy glow over everything', 2.5, 0.5),

  fx('Light', 'light_leak', 'Light leak', 'Warm light spills across', 1.8),
  fx('Light', 'sheen', 'Sheen', 'A bright line sweeps over', 0.9),
  fx('Light', 'glow', 'Glow', 'Bright areas bloom', 2, 0.5),
  fx('Light', 'flare', 'Sun flare', 'A soft flare drifts through', 2.2),
  fx('Light', 'god_rays', 'Light rays', 'Beams fan down from the top', 2.5, 0.5),
  fx('Light', 'party', 'Party lights', 'Colored light rolls through', 2.5, 0.5),
  fx('Light', 'fade_in', 'Fade from black', 'Opens out of black', 0.8, 1),
  fx('Light', 'fade_out', 'Fade to black', 'Closes to black', 0.8, 1),
  fx('Light', 'white_out', 'White out', 'Clears from white', 0.6, 0.8, { flashes: true }),
  fx('Light', 'lightning', 'Lightning', 'One bright strike', 0.5, 0.7, { flashes: true }),

  fx('Glitch', 'rgb_split', 'Color split', 'Red and blue pull apart', 0.8),
  fx('Glitch', 'signal_loss', 'Signal loss', 'Slices slip sideways', 0.7),
  fx('Glitch', 'tape', 'Old tape', 'Soft lines and drifting color', 2.5),
  fx('Glitch', 'tracking', 'Bad tracking', 'A torn band rolls down', 1.6),
  fx('Glitch', 'pixelate', 'Pixelate', 'Breaks into blocks and clears', 0.9),
  fx('Glitch', 'censor', 'Hide the middle', 'Blocks over the center', 1.5, 0.7),
  fx('Glitch', 'scanlines', 'Scan lines', 'Fine screen lines', 2.5, 0.5),
  fx('Glitch', 'static', 'Static', 'Noise builds and fades', 0.9),
  fx('Glitch', 'invert', 'Negative', 'Flips the colors for a moment', 0.35, 1, { flashes: true }),

  fx('Color', 'mono', 'Black and white', 'Drains the color, then returns it', 1.5, 1),
  fx('Color', 'color_pop', 'Color pop', 'Color surges and settles', 1.2),
  fx('Color', 'duo_violet', 'Violet duotone', 'Two tones, violet and cream', 2, 0.9),
  fx('Color', 'duo_ember', 'Ember duotone', 'Two tones, orange and ink', 2, 0.9),
  fx('Color', 'night_scope', 'Night scope', 'Green, grainy and round', 2.5, 0.9),
  fx('Color', 'heat', 'Heat', 'Burns toward red and gold', 2, 0.7),
  fx('Color', 'freeze_blue', 'Cold snap', 'Ice blue creeps in', 1.6, 0.8),
  fx('Color', 'ink_lines', 'Ink lines', 'Turns edges into a drawing', 1.6, 0.9),
  fx('Color', 'halftone', 'Print dots', 'Comic dots over the picture', 2, 0.6),

  fx('Film', 'letterbox', 'Cinema bars', 'Black bars slide in', 3, 0.6),
  fx('Film', 'old_film', 'Old film', 'Scratches, dust and warm gray', 2.5),
  fx('Film', 'film_strip', 'Film strip', 'Sprocket holes down the sides', 2.5),
  fx('Film', 'viewfinder', 'Viewfinder', 'Camera corners and a timer', 3, 0.8),
  fx('Film', 'instant_photo', 'Instant photo', 'Shrinks onto a white print', 2),
  fx('Film', 'burnt_edge', 'Burnt edge', 'Dark, singed borders', 2.5),
  fx('Film', 'shutter', 'Shutter', 'Blades close and open once', 0.5, 1),

  fx('Split', 'mirror', 'Mirror', 'Left half reflected on the right', 2, 1),
  fx('Split', 'mirror_up', 'Reflection', 'Top half reflected below', 2, 1),
  fx('Split', 'twin', 'Side by side', 'The same shot twice', 2, 1),
  fx('Split', 'quad', 'Four up', 'The same shot in four squares', 2, 1),
  fx('Split', 'strips', 'Three strips', 'Three bands, each a little closer', 2, 0.6),
  fx('Split', 'echo', 'Echo', 'Smaller copies inside the shot', 1.6, 0.6),
  fx('Split', 'shards', 'Shards', 'Tilted pieces slide together', 0.8, 0.7),

  fx('Overlay', 'confetti', 'Confetti', 'Paper falls from the top', 2.5),
  fx('Overlay', 'snow', 'Snow', 'Slow flakes', 3),
  fx('Overlay', 'rain', 'Rain', 'Fine slanted rain', 3),
  fx('Overlay', 'embers', 'Embers', 'Glowing sparks rise', 2.5),
  fx('Overlay', 'bubbles', 'Bubbles', 'Soft circles float up', 3),
  fx('Overlay', 'petals', 'Petals', 'Pink petals tumble down', 3),
  fx('Overlay', 'hearts', 'Hearts', 'Hearts float up', 2.2),
  fx('Overlay', 'sparkle', 'Sparkle', 'Small stars twinkle', 2),
  fx('Overlay', 'speed_lines', 'Speed lines', 'Comic lines rush at the middle', 0.9),
  fx('Overlay', 'shockwave', 'Shockwave', 'A ring bursts outward', 0.6),
  fx('Overlay', 'target', 'Target lock', 'Brackets close on the middle', 1.4, 0.8),
  fx('Overlay', 'circle_it', 'Circle it', 'A hand-drawn ring', 1.6, 0.8),
  fx('Overlay', 'arrow', 'Look here', 'An arrow bobs toward the middle', 1.8, 0.8),

  fx('Text', 'big_title', 'Big title', 'Large words across the middle', 2, 0.8, { label: 'Wait for it' }),
  fx('Text', 'slam', 'Word slam', 'One word lands hard', 1, 0.8, { label: 'No way' }),
  fx('Text', 'typed', 'Typed line', 'Letters appear one by one', 2.5, 0.8, { label: 'Nobody saw this coming' }),
  fx('Text', 'lower_third', 'Name strip', 'A name along the bottom', 3, 0.8, { label: 'Name goes here' }),
  fx('Text', 'chapter', 'Chapter card', 'A small heading at the top', 2.2, 0.8, { label: 'Part one' }),
  fx('Text', 'tag', 'Tilted tag', 'A label stuck on at an angle', 2, 0.8, { label: 'Actually happened' }),
  fx('Text', 'ticker', 'Ticker', 'Words run along the bottom', 4, 0.8, { label: 'You are watching this live' }),
  fx('Text', 'quote', 'Quote', 'Words on a dark card', 3, 0.8, { label: 'Say that again' }),
  fx('Text', 'count_up', 'Count up', 'A number climbs to yours', 1.6, 0.8, { label: '100' }),
  fx('Text', 'countdown', 'Countdown', 'Three, two, one', 3, 0.8, { label: '3' }),
  fx('Text', 'progress', 'Progress bar', 'Fills as the effect plays', 5, 0.8),
  fx('Text', 'end_card', 'End card', 'Dims the end and shows a line', 2.5, 0.8, { label: 'More tomorrow' }),
];

const FX_BY_ID = new Map(FX.map((f) => [f.id, f]));
export const fxSpec = (id: string | undefined): FxSpec | undefined => (id ? FX_BY_ID.get(id) : undefined);
export const FX_GROUPS: readonly FxGroup[] = ['Motion', 'Focus', 'Light', 'Glitch', 'Color', 'Film', 'Split', 'Overlay', 'Text'];

/* ---------- Transitions ---------- */

export type TransitionGroup = 'Basic' | 'Slide' | 'Wipe' | 'Shape' | 'Camera' | 'Light';
type TransitionRow = readonly [id: string, label: string, group: TransitionGroup];

/** The first five are the original ones; an edit saved with them opens in older builds. */
export const TRANSITION_ROWS = [
  ['whip_pan', 'Whip pan', 'Camera'],
  ['zoom_in', 'Zoom in', 'Camera'],
  ['glitch', 'Glitch', 'Camera'],
  ['flash_cut', 'Flash cut', 'Light'],
  ['dissolve', 'Cross dissolve', 'Basic'],
  ['dip_black', 'Dip to black', 'Basic'],
  ['blur_through', 'Blur through', 'Basic'],
  ['pixel_through', 'Pixel through', 'Basic'],
  ['push_left', 'Push left', 'Slide'],
  ['push_right', 'Push right', 'Slide'],
  ['push_up', 'Push up', 'Slide'],
  ['push_down', 'Push down', 'Slide'],
  ['slide_over', 'Slide over', 'Slide'],
  ['drop_in', 'Drop in', 'Slide'],
  ['peel_away', 'Pull away', 'Slide'],
  ['wipe_left', 'Wipe left', 'Wipe'],
  ['wipe_right', 'Wipe right', 'Wipe'],
  ['wipe_up', 'Wipe up', 'Wipe'],
  ['wipe_down', 'Wipe down', 'Wipe'],
  ['wipe_slant', 'Slanted wipe', 'Wipe'],
  ['clock', 'Clock', 'Wipe'],
  ['blinds', 'Blinds', 'Wipe'],
  ['bars', 'Falling bars', 'Wipe'],
  ['checker', 'Checker', 'Wipe'],
  ['iris_open', 'Circle open', 'Shape'],
  ['iris_close', 'Circle close', 'Shape'],
  ['diamond', 'Diamond', 'Shape'],
  ['star', 'Star', 'Shape'],
  ['doors', 'Doors', 'Shape'],
  ['zoom_out', 'Zoom out', 'Camera'],
  ['zoom_through', 'Fly through', 'Camera'],
  ['spin', 'Spin', 'Camera'],
  ['squeeze', 'Squeeze', 'Camera'],
  ['light_burn', 'Light burn', 'Light'],
] as const satisfies readonly TransitionRow[];
export type TransitionKind = (typeof TRANSITION_ROWS)[number][0];
export const TRANSITION_IDS: readonly TransitionKind[] = TRANSITION_ROWS.map((r) => r[0]);

/* ---------- Color looks ---------- */

export type Tint = { color: string; mode: 'multiply' | 'screen' | 'overlay' | 'soft-light' | 'lighten' | 'color'; alpha: number };
type LookRow = readonly [id: string, label: string, filter: string, tints?: readonly Tint[]];

/** Browser filters plus, for some, one or two flat color layers. The first five are the original ones. */
export const LOOK_ROWS = [
  ['none', 'Original', 'none'],
  ['clean_pop', 'Clean pop', 'contrast(1.06) saturate(1.12) brightness(1.03)'],
  ['vivid_gamer', 'Vivid', 'contrast(1.14) saturate(1.32) brightness(1.04)'],
  ['high_contrast', 'High contrast', 'contrast(1.24) saturate(1.06) brightness(0.98)'],
  ['warm_irl', 'Warm', 'contrast(1.05) saturate(1.15) sepia(0.14) brightness(1.04)'],
  ['golden', 'Golden hour', 'contrast(1.04) saturate(1.18) brightness(1.05)', [{ color: '#ff9d3c', mode: 'soft-light', alpha: 0.42 }]],
  ['cold_night', 'Cold night', 'contrast(1.12) saturate(0.86) brightness(0.92)', [{ color: '#1d4e9e', mode: 'soft-light', alpha: 0.55 }]],
  ['teal_ember', 'Teal and ember', 'contrast(1.12) saturate(1.1)', [{ color: '#ff8a4a', mode: 'soft-light', alpha: 0.3 }, { color: '#0a3a40', mode: 'lighten', alpha: 0.6 }]],
  ['faded', 'Faded print', 'contrast(0.86) saturate(0.78) brightness(1.06)', [{ color: '#2b2433', mode: 'lighten', alpha: 0.85 }]],
  ['matte', 'Matte', 'contrast(0.92) saturate(0.9) brightness(1.02)', [{ color: '#23211f', mode: 'lighten', alpha: 0.9 }]],
  ['noir', 'Noir', 'grayscale(1) contrast(1.38) brightness(0.94)'],
  ['silver', 'Silver', 'grayscale(1) contrast(1.08) brightness(1.06)'],
  ['rose', 'Rose', 'saturate(1.05) brightness(1.04)', [{ color: '#ff6f9c', mode: 'soft-light', alpha: 0.38 }]],
  ['forest', 'Forest', 'contrast(1.06) saturate(0.95)', [{ color: '#2f7a4b', mode: 'soft-light', alpha: 0.42 }]],
  ['candy', 'Candy', 'contrast(1.02) saturate(1.45) brightness(1.08)', [{ color: '#c58bff', mode: 'soft-light', alpha: 0.28 }]],
  ['arcade', 'Arcade', 'contrast(1.2) saturate(1.5)', [{ color: '#5a2bff', mode: 'soft-light', alpha: 0.4 }]],
  ['bleach', 'Bleached', 'contrast(1.32) saturate(0.5) brightness(1.06)'],
  ['dusty', 'Dusty road', 'sepia(0.36) contrast(1.06) saturate(0.92)'],
  ['midnight', 'Midnight', 'contrast(1.16) saturate(0.7) brightness(0.78)', [{ color: '#2a1f6b', mode: 'soft-light', alpha: 0.6 }]],
  ['fresh', 'Fresh', 'contrast(1.03) saturate(1.16) brightness(1.1)', [{ color: '#8fe3ff', mode: 'soft-light', alpha: 0.24 }]],
] as const satisfies readonly LookRow[];
export type ColorLook = (typeof LOOK_ROWS)[number][0];
export const LOOK_IDS: readonly ColorLook[] = LOOK_ROWS.map((r) => r[0]);
const LOOK_BY_ID = new Map<string, LookRow>(LOOK_ROWS.map((r) => [r[0], r]));
export const lookLabel = (id: ColorLook): string => LOOK_BY_ID.get(id)?.[1] ?? 'Original';
export const lookFilter = (id: ColorLook): string => LOOK_BY_ID.get(id)?.[2] ?? 'none';
export const lookTints = (id: ColorLook): readonly Tint[] => LOOK_BY_ID.get(id)?.[3] ?? [];

/* ---------- Caption styles ---------- */

export const CAPTION_ROWS = [
  ['pop', 'Pop'],
  ['clean', 'Clean'],
  ['bar', 'Bar'],
  ['karaoke_box', 'Karaoke box'],
  ['highlight', 'Highlight'],
  ['outline', 'Outline'],
  ['neon', 'Neon'],
  ['typed', 'Typed'],
  ['one_word', 'One word'],
  ['block', 'Block'],
  ['underline', 'Underline'],
  ['follow', 'Follow along'],
] as const;
export type CaptionStyle = (typeof CAPTION_ROWS)[number][0];
export const CAPTION_IDS: readonly CaptionStyle[] = CAPTION_ROWS.map((r) => r[0]);

/** The values every earlier build knows, which is all a tiltup.template/1 file may use. */
export const FIRST_LOOKS: readonly string[] = LOOK_IDS.slice(0, 5);
export const FIRST_CAPTIONS: readonly string[] = CAPTION_IDS.slice(0, 5);
export const FIRST_TRANSITIONS: readonly string[] = TRANSITION_IDS.slice(0, 5);

/* ---------- Combos: several effects and sounds from one tap ---------- */

export type ComboSpec = {
  id: string;
  name: string;
  blurb: string;
  fx: ReadonlyArray<readonly [id: string, delay: number, seconds?: number, label?: string]>;
  sounds: ReadonlyArray<readonly [kind: string, delay: number, volume?: number]>;
};

export const COMBOS: readonly ComboSpec[] = [
  { id: 'big_moment', name: 'Big moment', blurb: 'Crash in, ring out, boom', fx: [['crash_zoom', 0], ['shockwave', 0.12]], sounds: [['bass_boom', 0.1, 0.9]] },
  { id: 'fail', name: 'That went badly', blurb: 'Drains to gray with a tilted tag', fx: [['mono', 0, 1.8], ['tilt_snap', 0], ['tag', 0.2, 1.6, 'It did not go well']], sounds: [['thud', 0, 0.8]] },
  { id: 'reveal', name: 'Reveal', blurb: 'Out of a blur into a bright line', fx: [['blur_in', 0, 0.9], ['sheen', 0.7]], sounds: [['riser', 0, 0.6], ['sparkle', 0.8, 0.6]] },
  { id: 'celebrate', name: 'Celebrate', blurb: 'Confetti, glow and a chime', fx: [['confetti', 0, 2.6], ['glow', 0, 1.4]], sounds: [['chime', 0, 0.7]] },
  { id: 'busted', name: 'Caught it', blurb: 'Target lock, then a hand-drawn ring', fx: [['target', 0, 1.1], ['circle_it', 1.0, 1.5]], sounds: [['tick', 0, 0.6], ['tick', 0.35, 0.6], ['pop', 1.0, 0.7]] },
  { id: 'rewatch', name: 'Watch that again', blurb: 'Old tape with a chapter card', fx: [['tape', 0, 2], ['chapter', 0, 1.8, 'Watch that again']], sounds: [['glitch', 0, 0.6]] },
  { id: 'tension', name: 'Tension', blurb: 'Heartbeat inside a spotlight', fx: [['heartbeat', 0, 3], ['spotlight', 0, 3]], sounds: [['heartbeat', 0, 0.8], ['heartbeat', 1, 0.8], ['heartbeat', 2, 0.8]] },
  { id: 'breakup', name: 'Signal drops', blurb: 'Slices slip and the color splits', fx: [['signal_loss', 0], ['rgb_split', 0.1]], sounds: [['static', 0, 0.5]] },
  { id: 'snapshot', name: 'Snapshot', blurb: 'Shutter, then an instant photo', fx: [['shutter', 0], ['instant_photo', 0.3, 1.8]], sounds: [['shutter', 0.1, 0.8]] },
  { id: 'cinema', name: 'Movie moment', blurb: 'Cinema bars and a slow push', fx: [['letterbox', 0, 3], ['push_in', 0, 3]], sounds: [['whoosh', 0, 0.5]] },
  { id: 'three_two_one', name: 'Three, two, one', blurb: 'A countdown with ticks and a hit', fx: [['countdown', 0, 3], ['shockwave', 3]], sounds: [['tick', 0, 0.7], ['tick', 1, 0.7], ['tick', 2, 0.7], ['bass_boom', 3, 0.9]] },
  { id: 'sign_off', name: 'Sign off', blurb: 'End card with a soft chime', fx: [['end_card', 0, 2.5]], sounds: [['chime', 0.2, 0.5]] },
];

/** What people type for a feeling, and the words the lists use for it. */
const ALSO: Readonly<Record<string, readonly string[]>> = {
  shake: ['quake', 'handheld', 'jolt'], earthquake: ['quake'], zoom: ['push', 'pull', 'closer'], hype: ['pulse', 'party', 'shock', 'confetti'],
  retro: ['old', 'tape', 'scan', 'film'], vhs: ['tape', 'tracking'], vintage: ['old', 'film', 'dusty', 'faded'], cinematic: ['cinema', 'movie', 'teal'],
  funny: ['bounce', 'jolt', 'magnif', 'record'], scary: ['heartbeat', 'spotlight', 'night', 'tension'], sad: ['mono', 'black and white', 'rain', 'cold'],
  love: ['heart', 'petal', 'rose'], glow: ['bloom', 'light'], warm: ['golden', 'heat', 'ember'], cold: ['blue', 'snow', 'midnight'],
  bw: ['black and white', 'noir', 'silver'], blur: ['focus', 'soft'], party: ['confetti', 'hype'], explosion: ['shock', 'quake'], fast: ['crash', 'speed', 'whip'],
  slow: ['drift'], subtitle: ['caption'], tiktok: ['tall'], pixel: ['blocks'], neon: ['arcade', 'party'], horror: ['static', 'night', 'heartbeat'],
};

/**
 * Case-blind search over names, groups and blurbs: every word typed has to appear somewhere, in its
 * plain form ("shake" finds "shaking") or as a word that means the same here.
 */
export function matches(query: string, ...text: Array<string | undefined>): boolean {
  const hay = text.join(' ').toLowerCase();
  return query.toLowerCase().trim().split(/\s+/).every((word) => {
    const root = word.replace(/(ing|es|e|s|y)$/, '');
    return hay.includes(root.length >= 4 ? root : word) || (ALSO[word] ?? []).some((w) => hay.includes(w));
  });
}
