/**
 * The creator's highlight colour: the swatches they pick from, and how effects
 * draw with it. Yellow comes first and is the default, so a creator who never
 * picks one doesn't get the editor's own brand colour.
 */
export const HIGHLIGHT_SWATCHES = ['#ffe600', '#3dff8a', '#36d6ff', '#ff4d4d', '#ff9a1f', '#b9a2ff'] as const;

const FALLBACK: [number, number, number] = [255, 230, 0];

/**
 * The highlight as captions and effects draw it: lower-case `#rrggbb`, or the
 * default yellow for anything else, so both always agree on one colour.
 */
export function highlightOf(value: string | undefined): string {
  const v = (value ?? '').trim().toLowerCase();
  return /^#[0-9a-f]{6}$/.test(v) ? v : HIGHLIGHT_SWATCHES[0];
}

function rgbOf(hex: string): [number, number, number] {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!m) return FALLBACK;
  return [parseInt(m[1], 16), parseInt(m[2], 16), parseInt(m[3], 16)];
}

/** `#rrggbb` as `rgba(r, g, b, alpha)`, for washes and see-through borders. */
export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = rgbOf(hex);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const INK_LUMINANCE = luminance('#111111');

/** Text drawn on the colour: near-black or white, whichever has the higher WCAG contrast. */
export function inkFor(hex: string): '#111111' | '#ffffff' {
  const l = luminance(hex);
  return (l + 0.05) / (INK_LUMINANCE + 0.05) >= 1.05 / (l + 0.05) ? '#111111' : '#ffffff';
}
