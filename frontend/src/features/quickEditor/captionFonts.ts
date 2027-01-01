export type CaptionFont = 'standard' | 'tall' | 'wide' | 'comic' | 'round' | 'marker';

/**
 * The fonts captions can be drawn in, named by how they feel. captionFonts.css ships the files.
 * A weight is the one weight that ships: asking for another makes the browser fake it. Standard
 * has none, since each caption style picks its own.
 */
export const CAPTION_FONTS: ReadonlyArray<{ id: CaptionFont; name: string; face: string; weight?: number }> = [
  { id: 'standard', name: 'Standard', face: 'Archivo Variable' },
  { id: 'tall', name: 'Tall', face: 'Anton', weight: 400 },
  { id: 'wide', name: 'Wide', face: 'Montserrat', weight: 900 },
  { id: 'comic', name: 'Comic', face: 'Bangers', weight: 400 },
  { id: 'round', name: 'Round', face: 'Baloo 2', weight: 800 },
  { id: 'marker', name: 'Marker', face: 'Permanent Marker', weight: 400 },
];

export const isCaptionFont = (v: unknown): v is CaptionFont => CAPTION_FONTS.some((f) => f.id === v);
export const captionFace = (id: CaptionFont) => CAPTION_FONTS.find((f) => f.id === id) ?? CAPTION_FONTS[0];

const without = (lacks: readonly string[]): string =>
  `doesn’t have ${lacks.slice(0, 4).join(' ')}${lacks.length > 4 ? ` or ${lacks.length - 4} more of your letters` : ''}. ${lacks.length === 1 ? 'It shows' : 'They show'} in another font, here and in the video.`;

/** Said before saving: these letters won't look like the rest. Empty when the font has them all. */
export const lettersNote = (id: CaptionFont, lacks: readonly string[]): string => (lacks.length ? `${captionFace(id).name} ${without(lacks)}` : '');

/** The same for a headline or an effect's words, which are always in Standard. Only letters in this text count. */
export const titleNote = (text: string, lacks: readonly string[]): string => {
  const drawn = `${text}${text.toUpperCase()}`.normalize('NFC');
  const own = lacks.filter((letter) => drawn.includes(letter));
  return own.length ? `Titles are in Standard, which ${without(own)}` : '';
};
