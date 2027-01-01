import { highlightOf, inkFor, withAlpha } from './colour';
import { fxSpec, lookFilter, lookTints } from './fx/catalog';
import { drawFx } from './fx/draw';
import { drawTransition, needsHold } from './fx/transitions';
import {
  CAPTION_SAFE_ZONE,
  CaptionLine,
  CaptionStyle,
  ColorLook,
  EditorEffect,
  NormalizedRect,
  OutputTimeMapping,
  PictureAdjust,
  QuickEditorState,
  SPEAKER_COLORS,
  TRANSITION_SECONDS,
  TransitionKind,
  clamp,
  fillsFrame,
  headlineSpot,
  pipCornerBox,
  getOutputDimensions,
  isFlash,
  isHookSegment,
  maskProfanity,
  outputTimeToSourceTime,
  segmentOutputSpans,
  stackedBands,
} from './model';
import { CAPTION_FONTS, captionFace } from './captionFonts';
import { drawnOrder, flowOf, wordsOf, wrapWords, type FlowPiece } from './textFlow';
import { CHAT_BURST_BOX, CHAT_BURST_SECONDS, CHAT_BURST_STEP, DEMO_CHAT } from './deck';

export type RenderCompositeOptions = {
  stickersMap?: Map<string, HTMLImageElement>;
  showGuides?: boolean;
  /**
   * Canvas pixels per output pixel, for a canvas drawn smaller through its
   * transform. Filter blur ignores the transform, so its radius is scaled here.
   */
  filterScale?: number;
};

const SYSTEM_STACK = '"Segoe UI", Arial, sans-serif';
const FONT_STACK = `"Archivo Variable", "Archivo", ${SYSTEM_STACK}`;

type CaptionFace = ReturnType<typeof captionFace>;

/** Longer than this and a font counts as not loaded, so a save never waits on one for good. */
const FONT_WAIT_MS = 15_000;

/** Whether a font is here, with its files for these words. Letters it doesn't have at all are `lacks`, below. */
async function fontReady(font: CaptionFace, words: string): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<FontFace[]>((done) => { timer = setTimeout(done, FONT_WAIT_MS, []); });
  // Every one of them has an H, so none back means the font isn't here.
  const here = document.fonts.load(`${font.weight ?? 800} 32px "${font.face}"`, `H${words}`).catch(() => []);
  const files = await Promise.race([here, late]);
  clearTimeout(timer);
  return files.length > 0;
}

/** The letters a font doesn't have. The browser takes those from the next font, so they measure the same without it. */
function lettersMissing(font: CaptionFace, words: string): string[] {
  const ctx = document.createElement('canvas').getContext('2d');
  if (!ctx) return [];
  const letters = [...new Set(words.normalize('NFC').match(/[\p{L}\p{N}\p{P}\p{S}]/gu) ?? [])]
    // Emoji come from the computer in every font.
    .filter((letter) => !/\p{Extended_Pictographic}|\p{Emoji_Modifier}|\p{Regional_Indicator}/u.test(letter));
  const next = font.weight ? FONT_STACK : SYSTEM_STACK;
  const sizes = (stack: string) => {
    ctx.font = `${font.weight ?? 800} 200px ${stack}`;
    return letters.map((letter) => {
      const m = ctx.measureText(letter);
      return [m.width, m.actualBoundingBoxLeft, m.actualBoundingBoxRight, m.actualBoundingBoxAscent, m.actualBoundingBoxDescent].join();
    });
  };
  const own = sizes(`"${font.face}", ${next}`);
  const without = sizes(next);
  return letters.filter((_, i) => own[i] === without[i]);
}

const inCapitals = (style: QuickEditorState['captions']['style']) => style === 'pop' || style === 'highlight' || style === 'one_word' || style === 'outline';

/** What the person should know about the fonts of their edit. All empty when there is nothing to say. */
export type FontNews = {
  /** A font the video is drawn in didn't load, and what to do about it. A save stops on this. */
  problem: string;
  /** Letters in the captions that the picked font doesn't have. */
  lacks: string[];
  /** Letters in the headline and other titles that Standard doesn't have. */
  titleLacks: string[];
};

/**
 * A canvas draws with a webfont only once the browser has loaded it, and no page text asks for
 * these, so the stage and the export ask for them first. Until then the browser uses another font
 * without a word, so this says when one didn't come. Each file covers some letters, so a font is
 * asked for the words it will draw. `canPick` is whether the page has fonts to pick from.
 */
export async function loadCanvasFont(state: QuickEditorState, canPick = true): Promise<FontNews> {
  const news: FontNews = { problem: '', lacks: [], titleLacks: [] };
  if (typeof document === 'undefined' || !document.fonts) return news;
  const standard = captionFace('standard');
  const picked = captionFace(state.captions.font);
  const said = state.captions.enabled ? state.captions.lines.map((l) => (l.words?.length ? l.words.map((w) => w.text).join(' ') : l.text)).join(' ').trim() : '';
  const words = inCapitals(state.captions.style) ? said.toUpperCase() : said;
  // The headline, and effects with words or a clock in them, are always in Standard.
  const titles = [state.hookHeadline, ...state.effects.map((e) => {
    const label = e.label || fxSpec(e.fx)?.label || (e.type === 'callout' || e.fx === 'viewfinder' ? '0' : '');
    return e.type === 'callout' || e.fx === 'slam' ? label.toUpperCase() : label;
  })].join(' ').trim();
  const lost = (font: CaptionFace, more: string) => { news.problem = `The ${font.name} font didn’t load. ${more}`; return news; };

  if (titles && !(await fontReady(standard, titles))) return lost(standard, 'Your titles are drawn in it, so try again.');
  news.titleLacks = lettersMissing(standard, titles);
  if (!said) return news;
  const another = canPick ? 'Try again, or pick another font for your captions.' : 'Try again.';
  if (!(await fontReady(picked, words))) return lost(picked, another);
  news.lacks = lettersMissing(picked, words);
  // Standard draws the ones it has, so it is needed for those.
  if (news.lacks.length && picked !== standard && !(await fontReady(standard, news.lacks.join('')))) return lost(standard, another);
  return news;
}

/** Loads every caption font, for the tiles that show them, and names the ones that didn't load. */
export async function loadCaptionFonts(): Promise<string[]> {
  if (typeof document === 'undefined' || !document.fonts) return [];
  const here = await Promise.all(CAPTION_FONTS.map((font) => fontReady(font, '')));
  return CAPTION_FONTS.filter((_, i) => !here[i]).map((font) => font.name);
}

/** A font that failed stays failed until its rule is new, so trying again puts the rule back. One still on its way is left to come. */
export function forgetLostFonts(): void {
  if (typeof document === 'undefined' || !document.fonts) return;
  const plain = (family: string) => family.replace(/["']/g, '');
  const lost = new Set([...document.fonts].filter((f) => f.status === 'error').map((f) => plain(f.family)));
  if (!lost.size) return;
  for (const sheet of document.styleSheets) {
    if (sheet.href && new URL(sheet.href).origin !== location.origin) continue;
    for (let i = 0; i < sheet.cssRules.length; i += 1) {
      const rule = sheet.cssRules[i];
      if (!(rule instanceof CSSFontFaceRule) || !lost.has(plain(rule.style.getPropertyValue('font-family')))) continue;
      const { cssText } = rule;
      sheet.deleteRule(i);
      sheet.insertRule(cssText, i);
    }
  }
}

type Context2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

type Layer = {
  canvas: HTMLCanvasElement | OffscreenCanvas;
  ctx: Context2D;
};

type RendererMemory = {
  /** Segment of the frame drawn last on this context. */
  lastSegmentId: string | null;
  /** The picture, without text or stickers, on screen when playback crossed into a held transition. */
  hold: Layer | null;
  /** Segment the hold gives way to; null when no hold is valid. */
  holdSegmentId: string | null;
  /** The last frame's picture before text and stickers, kept only when a held transition follows its segment. */
  picture: Layer | null;
  /** Segment of that picture; null when the last frame kept none. */
  pictureSegmentId: string | null;
  /** Output time that picture was drawn at. */
  pictureTime: number;
  scratch: Layer | null;
  tint: Layer | null;
  grain: CanvasPattern | null;
};

// Keyed by context so the preview and the exporter each keep their own hold
// without either caller passing state in.
const rendererMemories = new WeakMap<Context2D, RendererMemory>();

function getRendererMemory(ctx: Context2D): RendererMemory {
  let memory = rendererMemories.get(ctx);
  if (!memory) {
    memory = {
      lastSegmentId: null,
      hold: null,
      holdSegmentId: null,
      picture: null,
      pictureSegmentId: null,
      pictureTime: 0,
      scratch: null,
      tint: null,
      grain: null,
    };
    rendererMemories.set(ctx, memory);
  }
  return memory;
}

function createLayer(width: number, height: number): Layer | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (ctx) return { canvas, ctx };
  }
  if (typeof document === 'undefined') return null;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  return ctx ? { canvas, ctx } : null;
}

function sizedLayer(layer: Layer | null, width: number, height: number): Layer | null {
  if (!layer) return createLayer(width, height);
  if (layer.canvas.width !== width || layer.canvas.height !== height) {
    layer.canvas.width = width;
    layer.canvas.height = height;
  }
  return layer;
}

function copyInto(layer: Layer, source: CanvasImageSource): void {
  layer.ctx.save();
  layer.ctx.globalCompositeOperation = 'copy';
  layer.ctx.drawImage(source, 0, 0);
  layer.ctx.restore();
}

function canvasMatches(ctx: Context2D, width: number, height: number): boolean {
  return ctx.canvas.width === width && ctx.canvas.height === height;
}

function easeOutCubic(p: number): number {
  const rest = 1 - clamp(p, 0, 1);
  return 1 - rest * rest * rest;
}

// Seeded so a frame redrawn at the same time, in preview or export, comes out the same.
function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function signedAdjust(value: number): number {
  return Number.isFinite(value) ? clamp(value, -1, 1) : 0;
}

/** The colour look followed by the picture adjustments; untouched adjustments add nothing. */
function getPictureFilter(look: ColorLook, adjust: PictureAdjust | undefined): string {
  const parts: string[] = [];
  if (lookFilter(look) !== 'none') parts.push(lookFilter(look));
  if (adjust) {
    const exposure = signedAdjust(adjust.exposure);
    const contrast = signedAdjust(adjust.contrast);
    const saturation = signedAdjust(adjust.saturation);
    if (exposure !== 0) parts.push(`brightness(${(1 + 0.6 * exposure).toFixed(3)})`);
    if (contrast !== 0) parts.push(`contrast(${(1 + 0.6 * contrast).toFixed(3)})`);
    if (saturation !== 0) parts.push(`saturate(${(1 + saturation).toFixed(3)})`);
  }
  return parts.length > 0 ? parts.join(' ') : 'none';
}

function getZoomScaleForTarget(
  effects: EditorEffect[],
  outputTime: number,
  target: 'cam' | 'game',
  isFrozen: boolean,
): number {
  let scale = isFrozen ? 1.04 : 1;
  for (const eff of effects) {
    if (eff.type !== 'zoom_punch') continue;
    if (eff.target !== 'both' && eff.target !== target) continue;
    const end = eff.start + eff.duration;
    if (outputTime >= eff.start && outputTime <= end && eff.duration > 0.01) {
      const p = (outputTime - eff.start) / eff.duration;
      const eased = 1 - Math.pow(p, 1.6);
      const peak = clamp(eff.intensity, 1.05, 1.6);
      scale = Math.max(scale, 1 + (peak - 1) * eased);
    }
  }
  return scale;
}

function getShakeOffsetForTarget(
  effects: EditorEffect[],
  outputTime: number,
  target: 'cam' | 'game',
  width: number,
): { dx: number; dy: number } {
  let dx = 0;
  let dy = 0;
  for (const eff of effects) {
    if (eff.type !== 'shake') continue;
    if (eff.target !== 'both' && eff.target !== target) continue;
    const end = eff.start + eff.duration;
    if (outputTime >= eff.start && outputTime <= end && eff.duration > 0.01) {
      const p = (outputTime - eff.start) / eff.duration;
      const decay = 1 - p;
      const amp = width * 0.014 * clamp(eff.intensity, 0.1, 1.5) * decay;
      dx += Math.sin(outputTime * 68) * amp;
      dy += Math.cos(outputTime * 53) * amp;
    }
  }
  return { dx, dy };
}

function drawCoverSourceRect(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource,
  srcW: number,
  srcH: number,
  normRect: NormalizedRect,
  dx: number,
  dy: number,
  dw: number,
  dh: number,
  zoom: number,
  shake: { dx: number; dy: number },
): void {
  const rx = clamp(normRect.x, 0, 0.94) * srcW;
  const ry = clamp(normRect.y, 0, 0.94) * srcH;
  const rw = Math.max(16, clamp(normRect.w, 0.05, 1) * srcW);
  const rh = Math.max(16, clamp(normRect.h, 0.05, 1) * srcH);

  const srcAspect = rw / rh;
  const dstAspect = dw / dh;

  let cropW = rw;
  let cropH = rh;
  if (srcAspect > dstAspect) {
    cropW = rh * dstAspect;
  } else {
    cropH = rw / dstAspect;
  }

  const safeZoom = clamp(zoom, 1, 2.2);
  const finalW = cropW / safeZoom;
  const finalH = cropH / safeZoom;
  const centerX = rx + rw / 2;
  const centerY = ry + rh / 2;

  const sx = clamp(centerX - finalW / 2, 0, Math.max(0, srcW - finalW));
  const sy = clamp(centerY - finalH / 2, 0, Math.max(0, srcH - finalH));

  ctx.save();
  ctx.beginPath();
  ctx.rect(dx, dy, dw, dh);
  ctx.clip();
  ctx.translate(shake.dx, shake.dy);
  ctx.drawImage(source, sx, sy, finalW, finalH, dx, dy, dw, dh);
  ctx.restore();
}

function drawRoundedRectPath(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

/** A caption's outline width: stroked on both sides of every glyph, half of it outside the letters. */
export function captionStroke(style: CaptionStyle, size: number): number {
  return Math.max(4, size * (style === 'highlight' ? 0.18 : 0.14));
}

/**
 * One caption row, laid out word by word from the words' widths and how much each is grown.
 * Pop and Highlight outline their words thickly and grow the emphasised one, so each of their
 * gaps is a space plus the outline of the two words beside it: the words keep a full space of
 * clear ground, and a grown word's neighbours move aside instead of being covered. The other
 * styles keep one plain space between words. Joined words have no gap in any style.
 */
export function layoutCaptionRow(
  style: CaptionStyle,
  widths: number[],
  grows: number[],
  space: number,
  fontSize: number,
  joined: Array<boolean | undefined> = [],
): { drawn: number[]; gaps: number[]; total: number } {
  const outline = style === 'pop' || style === 'highlight' ? captionStroke(style, fontSize) : 0;
  const drawn = widths.map((w, i) => w * grows[i]);
  const gaps = widths.slice(1).map((_, i) => (joined[i + 1] ? 0 : space + (outline * (grows[i] + grows[i + 1])) / 2));
  const total = drawn.reduce((a, b) => a + b, 0) + gaps.reduce((a, b) => a + b, 0);
  return { drawn, gaps, total };
}

/** What a caption is drawn from: a word, or a part of one, with the time it is said. */
type CaptionPiece = FlowPiece & { start: number; end: number };

function drawCaptions(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  width: number,
  height: number,
  state: QuickEditorState,
  outputTime: number,
): void {
  if (!state.captions.enabled || state.captions.lines.length === 0) return;

  const activeLine: CaptionLine | undefined = state.captions.lines.find(
    (line) => outputTime >= line.start && outputTime <= line.end && line.text.trim(),
  );
  if (!activeLine) return;

  const scaleFactor = width / 1080;
  let fontSize = Math.round(clamp(state.captions.fontSize, 28, 110) * scaleFactor);

  const isPortrait = height >= width;
  const safeLeft = isPortrait ? width * CAPTION_SAFE_ZONE.leftRatio : width * 0.08;
  const safeRight = isPortrait ? width * CAPTION_SAFE_ZONE.rightRatio : width * 0.92;
  const safeTop = isPortrait ? height * CAPTION_SAFE_ZONE.topRatio : height * 0.12;
  const safeBottom = isPortrait ? height * CAPTION_SAFE_ZONE.bottomRatio : height * 0.9;

  const maxLineWidth = Math.max(220, safeRight - safeLeft);
  const centerX = (safeLeft + safeRight) / 2;
  const centerY = clamp(state.captions.yRatio * height, safeTop + fontSize, safeBottom - fontSize);

  const rawWords =
    activeLine.words && activeLine.words.length > 0
      ? activeLine.words
      : activeLine.text
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((token, idx, arr) => {
            const span = Math.max(0.1, activeLine.end - activeLine.start);
            const step = span / arr.length;
            return {
              text: token,
              start: activeLine.start + idx * step,
              end: activeLine.start + (idx + 1) * step,
            };
          });

  const style = state.captions.style;
  const flow = flowOf(rawWords.map((w) => w.text).join(' '));
  const words: CaptionPiece[] = rawWords.flatMap((w) => {
    const text = state.captions.profanityMask ? maskProfanity(w.text) : w.text;
    const parts = wordsOf(inCapitals(style) ? text.toUpperCase() : text);
    // Words written with no space between them share the time by length.
    const step = (w.end - w.start) / Math.max(1, parts.reduce((sum, part) => sum + part.text.length, 0));
    let at = w.start;
    return parts.map((part) => ({ ...part, start: at, end: (at += step * part.text.length) }));
  });
  // One word shows only the word being said, or the last one said, so a pause never blanks it.
  const said = words.filter((w) => w.start <= outputTime);
  const displayWords = style === 'one_word' ? [said[said.length - 1] ?? words[0]].filter(Boolean) : words;
  if (style === 'one_word') fontSize = Math.round(fontSize * 1.6);
  if (displayWords.length === 0) return;

  const speaker = activeLine.speaker ?? 0;
  const baseColor = (speaker > 0 && SPEAKER_COLORS[speaker]) || '#f8f9fb';

  const color = highlightOf(state.captions.highlightColor);
  const face = captionFace(state.captions.font);
  const fontStack = face.weight ? `"${face.face}", ${FONT_STACK}` : FONT_STACK;
  const fontWeight = face.weight ?? (style === 'highlight' || style === 'one_word' || style === 'outline' ? 900 : 800);
  const fitWidth = maxLineWidth * 0.94;
  const strokeFor = (size: number) => captionStroke(style, size);
  const isActive = (w: CaptionPiece) => outputTime >= w.start && outputTime <= w.end + 0.04;
  // The emphasised word grows about its centre: Pop starts at 1.14 and settles to 1.10.
  const activeGrow = style === 'pop' ? 1.14 : style === 'highlight' ? 1.1 : 1;
  const growOf = (w: CaptionPiece) => {
    if (!isActive(w)) return 1;
    if (style === 'pop') return 1.14 - clamp((outputTime - w.start) / 0.12, 0, 1) * 0.04;
    return style === 'highlight' ? 1.1 : 1;
  };

  ctx.save();
  ctx.textBaseline = 'middle';
  ctx.font = `${fontWeight} ${fontSize}px ${fontStack}`;

  const layoutRow = (row: CaptionPiece[], grows: number[]) => {
    const widths = row.map((w) => ctx.measureText(w.text).width);
    return { widths, ...layoutCaptionRow(style, widths, grows, ctx.measureText(' ').width, fontSize, row.map((w) => w.joined)) };
  };
  const plain = (row: CaptionPiece[]) => layoutRow(row, row.map(() => 1));

  // Wrap words into rows that fit inside maxLineWidth, laid out as drawn.
  const wrapped: CaptionPiece[][] = [];
  let currentRow: CaptionPiece[] = [];
  for (const word of displayWords) {
    if (currentRow.length > 0 && plain([...currentRow, word]).total > fitWidth) {
      wrapped.push(currentRow);
      currentRow = [word];
    } else {
      currentRow.push(word);
    }
  }
  if (currentRow.length > 0) wrapped.push(currentRow);
  // From here on a row is in the order it is drawn, left to right.
  const rows: CaptionPiece[][] = drawnOrder(wrapped, flow);

  // A lone long word can overflow its row, and any one word may be the grown
  // one. Shrink the whole caption until every row fits with its widest word
  // grown, so the wrap and the size hold still while the emphasis moves along.
  const needed = Math.max(
    ...rows.map((row) => {
      const { widths, total } = plain(row);
      const stroke = strokeFor(fontSize);
      return total + Math.max(...widths.map((w) => (activeGrow - 1) * (w + stroke)));
    }),
  );
  if (needed > fitWidth) {
    fontSize = Math.floor((fontSize * fitWidth) / needed);
    ctx.font = `${fontWeight} ${fontSize}px ${fontStack}`;
  }

  // Fonts sit at different heights on the same line. Capitals go where Standard's are, so they stay centred in their boxes.
  let drop = 0;
  if (face.weight) {
    const capitals = () => {
      const h = ctx.measureText('H');
      return (h.actualBoundingBoxAscent - h.actualBoundingBoxDescent) / 2;
    };
    const own = capitals();
    const picked = ctx.font;
    ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
    drop = own - capitals();
    ctx.font = picked;
  }

  const lineHeight = fontSize * 1.24;
  const blockStartY = centerY - ((rows.length - 1) * lineHeight) / 2;

  for (let rowIdx = 0; rowIdx < rows.length; rowIdx += 1) {
    const rowWords = rows[rowIdx];
    const rowY = blockStartY + rowIdx * lineHeight;
    const grows = rowWords.map(growOf);
    const { widths, drawn, gaps, total } = layoutRow(rowWords, grows);

    if (style === 'bar' || style === 'block') {
      const padX = fontSize * 0.38;
      const padY = fontSize * 0.24;
      ctx.fillStyle = style === 'block' ? color : 'rgba(12, 13, 16, 0.88)';
      drawRoundedRectPath(
        ctx,
        centerX - total / 2 - padX,
        rowY - fontSize / 2 - padY,
        total + padX * 2,
        fontSize + padY * 2,
        (style === 'block' ? 4 : 10) * scaleFactor,
      );
      ctx.fill();
    }

    let cursorX = centerX - total / 2;
    const lefts = drawn.map((w, i) => {
      const left = cursorX;
      cursorX += w + (gaps[i] ?? 0);
      return left;
    });

    const drawWord = (i: number, part: 'behind' | 'letters') => {
      const word = rowWords[i];
      const token = word.text;
      const tokenW = widths[i];
      const active = isActive(word);
      const wordCenterX = lefts[i] + drawn[i] / 2;
      const boxed = style === 'karaoke_box' && active;

      if (boxed && part === 'behind' && !(word.joined && i > 0 && isActive(rowWords[i - 1]))) {
        // One box for pieces of a word side by side. It stays off the letters of a joined word beside it.
        let last = i;
        while (rowWords[last + 1]?.joined && isActive(rowWords[last + 1])) last += 1;
        const pad = (joined: boolean | undefined) => fontSize * (joined ? 0.04 : 0.18);
        const left = lefts[i] - pad(i > 0 && word.joined);
        const right = lefts[last] + drawn[last] + pad(rowWords[last + 1]?.joined);
        const boxPadY = fontSize * 0.14;
        ctx.fillStyle = color;
        drawRoundedRectPath(ctx, left, rowY - fontSize / 2 - boxPadY, right - left, fontSize + boxPadY * 2, 8 * scaleFactor);
        ctx.fill();
      }

      // Typed words keep their place in the row and appear when they are said.
      if (style === 'typed' && outputTime < word.start) return;

      ctx.save();
      ctx.textAlign = 'center';
      if (word.flow) ctx.direction = word.flow;
      if (style === 'follow' && outputTime < word.start) ctx.globalAlpha = 0.45;
      if (grows[i] !== 1) {
        ctx.translate(wordCenterX, rowY);
        ctx.scale(grows[i], grows[i]);
        ctx.translate(-wordCenterX, -rowY);
      }

      if (!boxed && style === 'neon') {
        // Shadows ignore the canvas transform, like blur does.
        ctx.shadowColor = color;
        ctx.shadowBlur = fontSize * 0.7 * (ctx.canvas.width / width);
      }
      // The boxed word is dark on its box: an outline would only blur its letters.
      if (part === 'behind' && !boxed && style !== 'block') {
        ctx.lineJoin = 'round';
        ctx.lineWidth = strokeFor(fontSize);
        ctx.strokeStyle = '#090a0d';
        ctx.strokeText(token, wordCenterX, rowY + drop);
        if (style === 'outline') {
          ctx.lineWidth = Math.max(2, fontSize * 0.1);
          ctx.strokeStyle = active ? color : baseColor;
          ctx.strokeText(token, wordCenterX, rowY + drop);
        }
        if (style === 'underline' && active) {
          ctx.fillStyle = color;
          drawRoundedRectPath(ctx, wordCenterX - tokenW / 2, rowY + fontSize * 0.5, tokenW, fontSize * 0.12, fontSize * 0.06);
          ctx.fill();
        }
      }

      if (part === 'letters') {
        if (style === 'block') {
          ctx.fillStyle = inkFor(color);
          if (!active) ctx.globalAlpha = 0.86;
        } else if (style === 'outline' && !active) {
          ctx.fillStyle = '#090a0d';
        } else if (boxed) {
          ctx.fillStyle = '#0c0d10';
        } else if (active && style !== 'clean' && style !== 'underline' && style !== 'one_word' && style !== 'typed') {
          ctx.fillStyle = color;
        } else {
          ctx.fillStyle = baseColor;
        }
        ctx.fillText(token, wordCenterX, rowY + drop);
      }
      ctx.restore();
    };

    // Joined words get all their outlines before any letters, so no outline covers the letter beside it.
    for (let i = 0; i < rowWords.length;) {
      let end = i + 1;
      while (rowWords[end]?.joined) end += 1;
      for (const part of ['behind', 'letters'] as const) for (let k = i; k < end; k += 1) drawWord(k, part);
      i = end;
    }
  }

  ctx.restore();
}

// ---------- Segment transitions ----------

type ActiveTransition = {
  kind: TransitionKind;
  /** Linear progress through the transition, 0..1. */
  p: number;
  eased: number;
};

const FLASH_GAP_SECONDS = 1;

/**
 * Flash cuts keep the editor's one-flash-per-second cap on one output-time
 * schedule. Flash effects always play (the editor already spaces them); a cut
 * flashes only when no flash effect, before or after, and no earlier flashing
 * cut is within a second of it. Otherwise it plays as a plain cut.
 */
function flashCutAllowed(state: QuickEditorState, segmentIndex: number): boolean {
  const effectFlashes = state.effects
    .filter((eff) => isFlash(eff) && eff.duration > 0.01)
    .map((eff) => eff.start);
  const spans = segmentOutputSpans(state);
  let lastFlash = -Infinity;
  for (let i = 1; i <= segmentIndex; i += 1) {
    if (state.segments[i].transitionIn !== 'flash_cut') continue;
    const at = spans[i].start;
    if (at - lastFlash < FLASH_GAP_SECONDS) continue;
    if (effectFlashes.some((t) => Math.abs(t - at) < FLASH_GAP_SECONDS)) continue;
    if (i === segmentIndex) return true;
    lastFlash = at;
  }
  return false;
}

function getActiveTransition(state: QuickEditorState, mapping: OutputTimeMapping): ActiveTransition | null {
  const seg = mapping.segment;
  if (!seg || !seg.transitionIn || mapping.segmentIndex <= 0) return null;
  if (mapping.localOut >= TRANSITION_SECONDS) return null;
  if (seg.transitionIn === 'flash_cut' && !flashCutAllowed(state, mapping.segmentIndex)) return null;
  const p = clamp(mapping.localOut / TRANSITION_SECONDS, 0, 1);
  return { kind: seg.transitionIn, p, eased: easeOutCubic(p) };
}

/**
 * Runs before anything is drawn: on the first frame of a held transition that follows
 * a frame of the segment before it, that frame's picture (kept before its text
 * and stickers) becomes the hold, if it is the outgoing frame at the cut and the
 * same size. Returns whether a hold for this segment is ready to paint; without
 * one the transition plays as a plain cut.
 */
function updateHold(
  memory: RendererMemory,
  state: QuickEditorState,
  mapping: OutputTimeMapping,
  transition: ActiveTransition | null,
  width: number,
  height: number,
): boolean {
  const seg = mapping.segment;
  const previousId = memory.lastSegmentId;
  memory.lastSegmentId = seg ? seg.id : null;
  if (!seg || !needsHold(transition?.kind)) {
    memory.holdSegmentId = null;
    return false;
  }
  const before = state.segments[mapping.segmentIndex - 1];
  const picture = memory.picture;
  if (
    before &&
    previousId === before.id &&
    memory.pictureSegmentId === before.id &&
    picture?.canvas.width === width &&
    picture.canvas.height === height
  ) {
    // A seek from earlier in the segment before leaves a picture from the
    // middle of it, not the frame at the cut; a transition must not show that.
    const cut = segmentOutputSpans(state)[mapping.segmentIndex].start;
    // A tenth of a second still covers a slow preview's last frame before the cut.
    if (Math.abs(cut - memory.pictureTime) <= Math.max(1.5 / (state.fps || 30), 0.1)) {
      [memory.hold, memory.picture] = [memory.picture, memory.hold];
      memory.holdSegmentId = seg.id;
    }
  }
  return memory.holdSegmentId === seg.id;
}

function drawGlitch(
  ctx: Context2D,
  memory: RendererMemory,
  scratch: Layer,
  width: number,
  height: number,
  strength: number,
  frameIndex: number,
): void {
  const split = Math.round(width * 0.03 * strength);
  if (split >= 1) {
    memory.tint = sizedLayer(memory.tint, width, height);
    const tint = memory.tint;
    if (tint) {
      // Red alone, shifted, added back onto green and blue: an RGB split
      // from three composite passes instead of a per-pixel loop.
      copyInto(tint, scratch.canvas);
      tint.ctx.save();
      tint.ctx.globalCompositeOperation = 'multiply';
      tint.ctx.fillStyle = '#ff0000';
      tint.ctx.fillRect(0, 0, width, height);
      tint.ctx.restore();
      ctx.globalCompositeOperation = 'multiply';
      ctx.fillStyle = '#00ffff';
      ctx.fillRect(0, 0, width, height);
      ctx.globalCompositeOperation = 'lighter';
      ctx.drawImage(tint.canvas, split, 0);
      ctx.globalCompositeOperation = 'source-over';
    }
  }
  const random = seededRandom(frameIndex * 2 + 1);
  for (let i = 0; i < 5; i += 1) {
    const sliceH = Math.max(2, Math.round(height * (0.012 + random() * 0.05)));
    const sliceY = Math.round(random() * (height - sliceH));
    const shift = Math.round((random() - 0.5) * width * 0.14 * strength);
    ctx.drawImage(scratch.canvas, 0, sliceY, width, sliceH, shift, sliceY, width, sliceH);
  }
}

/**
 * Whip pan, zoom and glitch redraw the finished picture, so every layout band
 * moves as one and nothing drawn later (text, stickers) moves with it.
 */
function applyMotionTransition(
  ctx: Context2D,
  memory: RendererMemory,
  transition: ActiveTransition,
  width: number,
  height: number,
  frameIndex: number,
): void {
  const { kind, p, eased } = transition;
  if (kind !== 'whip_pan' && kind !== 'zoom_in' && kind !== 'glitch') return;
  const glitch = kind === 'glitch' && p < 0.6 ? 1 - easeOutCubic(p / 0.6) : 0;
  if (kind === 'glitch' && glitch < 0.01) return;
  if (!canvasMatches(ctx, width, height)) return;
  memory.scratch = sizedLayer(memory.scratch, width, height);
  const scratch = memory.scratch;
  if (!scratch) return;
  copyInto(scratch, ctx.canvas);

  ctx.save();
  if (kind === 'zoom_in') {
    const scale = 1.25 - 0.25 * eased;
    ctx.translate(width / 2, height / 2);
    ctx.scale(scale, scale);
    ctx.translate(-width / 2, -height / 2);
    ctx.drawImage(scratch.canvas, 0, 0);
  } else if (kind === 'whip_pan') {
    const offset = width * 0.35 * (1 - eased);
    ctx.drawImage(scratch.canvas, offset, 0);
    if (offset >= 1) {
      // Mirror the frame's own left edge into the gap (an offset + mirror-edge
      // whip) rather than showing an empty band beside the incoming frame.
      ctx.translate(offset, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(scratch.canvas, 0, 0, offset, height, 0, 0, offset, height);
    }
  } else {
    drawGlitch(ctx, memory, scratch, width, height, glitch, frameIndex);
  }
  ctx.restore();

  const blur = kind === 'whip_pan' ? 14 * (1 - eased) : 0;
  if (blur >= 0.5 && 'filter' in ctx) {
    // One blur over the joined halves, drawn over the sharp copy, so neither
    // the mirror seam nor the canvas edge darkens.
    copyInto(scratch, ctx.canvas);
    ctx.save();
    ctx.filter = `blur(${blur.toFixed(2)}px)`;
    ctx.drawImage(scratch.canvas, 0, 0);
    ctx.restore();
  }
}

// ---------- Picture finish: vignette and grain ----------

function drawVignette(ctx: Context2D, width: number, height: number, strength: number): void {
  ctx.save();
  // A unit circle stretched to the frame, so the falloff follows the frame's shape.
  ctx.translate(width / 2, height / 2);
  ctx.scale(width / 2, height / 2);
  const gradient = ctx.createRadialGradient(0, 0, 0.55 - 0.25 * strength, 0, 0, Math.SQRT2);
  gradient.addColorStop(0, 'rgba(0, 0, 0, 0)');
  gradient.addColorStop(0.45, `rgba(0, 0, 0, ${(0.3 * strength).toFixed(3)})`);
  gradient.addColorStop(1, `rgba(0, 0, 0, ${(0.85 * strength).toFixed(3)})`);
  ctx.fillStyle = gradient;
  ctx.fillRect(-1, -1, 2, 2);
  ctx.restore();
}

const GRAIN_TILE_SIZE = 256;
let grainTile: Layer | null | undefined;

function getGrainPattern(ctx: Context2D, memory: RendererMemory): CanvasPattern | null {
  if (memory.grain) return memory.grain;
  if (grainTile === undefined) {
    grainTile = createLayer(GRAIN_TILE_SIZE, GRAIN_TILE_SIZE);
    if (grainTile) {
      const image = grainTile.ctx.createImageData(GRAIN_TILE_SIZE, GRAIN_TILE_SIZE);
      const random = seededRandom(0x5eed);
      for (let i = 0; i < image.data.length; i += 4) {
        // A soft spread around mid grey, which an overlay blend leaves unchanged on average.
        const value = 128 + (random() + random() - 1) * 110;
        image.data[i] = value;
        image.data[i + 1] = value;
        image.data[i + 2] = value;
        image.data[i + 3] = 255;
      }
      grainTile.ctx.putImageData(image, 0, 0);
    }
  }
  if (!grainTile) return null;
  memory.grain = ctx.createPattern(grainTile.canvas, 'repeat');
  return memory.grain;
}

function drawGrain(
  ctx: Context2D,
  memory: RendererMemory,
  width: number,
  height: number,
  strength: number,
  frameIndex: number,
): void {
  const pattern = getGrainPattern(ctx, memory);
  if (!pattern) return;
  const random = seededRandom(frameIndex * 2 + 2);
  const offsetX = Math.floor(random() * GRAIN_TILE_SIZE);
  const offsetY = Math.floor(random() * GRAIN_TILE_SIZE);
  ctx.save();
  ctx.globalCompositeOperation = 'overlay';
  ctx.globalAlpha = 0.35 * strength;
  ctx.fillStyle = pattern;
  ctx.translate(offsetX, offsetY);
  ctx.fillRect(-offsetX, -offsetY, width, height);
  ctx.restore();
}

// ---------- Headline card ----------

function fitWithEllipsis(ctx: Context2D, text: string, maxWidth: number): string {
  if (ctx.measureText(text).width <= maxWidth) return text;
  let cut = text;
  while (cut.length > 1 && ctx.measureText(`${cut}…`).width > maxWidth) {
    cut = cut.slice(0, -1).trimEnd();
  }
  return `${cut}…`;
}

function drawHeadline(ctx: Context2D, width: number, height: number, headline: string, spot: ReturnType<typeof headlineSpot>): void {
  const words = wordsOf(headline);
  if (words.length === 0) return;
  const maxCardW = width * spot.maxWidth;
  const minFontSize = Math.round(height * 0.022);
  let fontSize = Math.round(height * 0.04);
  let padX = fontSize * 0.55;
  let lines: string[] = [];
  const widthOf = (line: string) => ctx.measureText(line).width;

  ctx.save();
  ctx.direction = flowOf(headline);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (;;) {
    ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
    padX = fontSize * 0.55;
    const textMaxW = maxCardW - padX * 2;
    lines = wrapWords(words, textMaxW, widthOf, spot.maxLines);
    if (lines.every((line) => widthOf(line) <= textMaxW) || fontSize <= minFontSize) break;
    fontSize = Math.max(minFontSize, Math.floor(fontSize * 0.9));
  }
  const textMaxW = maxCardW - padX * 2;
  lines = lines.map((line) => fitWithEllipsis(ctx, line, textMaxW));

  const lineHeight = fontSize * 1.18;
  const padY = fontSize * 0.42;
  const textW = Math.max(...lines.map(widthOf));
  const cardW = Math.min(maxCardW, textW + padX * 2);
  const cardH = lines.length * lineHeight + padY * 2;
  const cardX = (width - cardW) / 2;
  const cardY = height * spot.centre - cardH / 2;

  ctx.fillStyle = 'rgba(10, 11, 14, 0.85)';
  drawRoundedRectPath(ctx, cardX, cardY, cardW, cardH, fontSize * 0.3);
  ctx.fill();
  ctx.fillStyle = '#f8f9fb';
  for (let i = 0; i < lines.length; i += 1) {
    ctx.fillText(lines[i], width / 2, cardY + padY + lineHeight * (i + 0.5));
  }
  ctx.restore();
}

const CHAT_NAME_COLORS = ['#b9a2ff', '#ff5c9d', '#e8ff5a'];

/**
 * The 7TV-style chat burst: made-up demo lines, one every CHAT_BURST_STEP,
 * under a tag that says so. Newest at the bottom, gone after CHAT_BURST_SECONDS.
 */
function drawChatBurst(ctx: Context2D, width: number, height: number, since: number): void {
  if (since < 0 || since > CHAT_BURST_SECONDS) return;
  const count = Math.min(DEMO_CHAT.length, Math.floor(since / CHAT_BURST_STEP) + 1);
  const s = width / 1080;
  const boxX = CHAT_BURST_BOX.x * width;
  const boxY = CHAT_BURST_BOX.y * height;
  const boxW = CHAT_BURST_BOX.w * width;
  const boxH = CHAT_BURST_BOX.h * height;
  const lineH = 58 * s;
  const gap = 10 * s;
  const padX = 18 * s;

  ctx.save();
  ctx.globalAlpha = clamp((CHAT_BURST_SECONDS - since) / 0.3, 0, 1);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';

  // The tag first: this chat is not real.
  const tag = 'Demo chat, made up';
  ctx.font = `800 ${Math.round(24 * s)}px ${FONT_STACK}`;
  const tagW = ctx.measureText(tag).width + padX * 2;
  const tagH = 40 * s;
  ctx.fillStyle = '#ff5c9d';
  drawRoundedRectPath(ctx, boxX, boxY, tagW, tagH, tagH / 2);
  ctx.fill();
  ctx.fillStyle = '#2b0716';
  ctx.fillText(tag, boxX + padX, boxY + tagH / 2);

  const fontSize = Math.round(30 * s);
  for (let k = 0; k < count; k += 1) {
    const { name, text } = DEMO_CHAT[k];
    const y = boxY + boxH - (count - k) * (lineH + gap) + gap;
    ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
    const nameW = ctx.measureText(`${name}: `).width;
    ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
    const textW = ctx.measureText(text).width;
    const pillW = Math.min(boxW, nameW + textW + padX * 2);
    ctx.fillStyle = 'rgba(9, 9, 10, 0.74)';
    drawRoundedRectPath(ctx, boxX, y, pillW, lineH, 14 * s);
    ctx.fill();
    ctx.font = `800 ${fontSize}px ${FONT_STACK}`;
    ctx.fillStyle = CHAT_NAME_COLORS[k % CHAT_NAME_COLORS.length];
    ctx.fillText(`${name}:`, boxX + padX, y + lineH / 2);
    ctx.font = `600 ${fontSize}px ${FONT_STACK}`;
    ctx.fillStyle = '#ffffff';
    ctx.fillText(text, boxX + padX + nameW, y + lineH / 2, Math.max(0, boxW - nameW - padX * 2));
  }
  ctx.restore();
}

export function renderCompositeFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  source: CanvasImageSource,
  sourceW: number,
  sourceH: number,
  state: QuickEditorState,
  outputTime: number,
  options: RenderCompositeOptions = {},
): void {
  const { width, height } = getOutputDimensions(state.aspect);
  const mapping = outputTimeToSourceTime(state, outputTime);
  const camZoom = getZoomScaleForTarget(state.effects, outputTime, 'cam', mapping.isFrozen);
  const gameZoom = getZoomScaleForTarget(state.effects, outputTime, 'game', mapping.isFrozen);
  const camShake = getShakeOffsetForTarget(state.effects, outputTime, 'cam', width);
  const gameShake = getShakeOffsetForTarget(state.effects, outputTime, 'game', width);
  const frameIndex = Math.floor(outputTime * (state.fps || 30) + 1e-6);
  const transition = getActiveTransition(state, mapping);
  const memory = getRendererMemory(ctx);
  const holdReady = updateHold(memory, state, mapping, transition, width, height);

  ctx.save();
  ctx.fillStyle = '#0b0c0e';
  ctx.fillRect(0, 0, width, height);

  const filterString = getPictureFilter(state.colorLook, state.adjust);
  if ('filter' in ctx) {
    ctx.filter = filterString;
  }

  if (state.layoutMode === 'stacked_cam_top' || state.layoutMode === 'stacked_game_top') {
    const bands = stackedBands(state, height, width, sourceW / sourceH);
    drawCoverSourceRect(ctx, source, sourceW, sourceH, state.camRect,
      0, bands.cam.y, width, bands.cam.h, camZoom, camShake);
    drawCoverSourceRect(ctx, source, sourceW, sourceH, state.gameRect,
      0, bands.game.y, width, bands.game.h, gameZoom, gameShake);
    if (bands.hud && state.hudRect) {
      // The HUD strip follows the game's zoom and shake: it is part of the game.
      drawCoverSourceRect(ctx, source, sourceW, sourceH, state.hudRect,
        0, bands.hud.y, width, bands.hud.h, gameZoom, gameShake);
    }

    // A crisp hairline at every seam between bands.
    ctx.filter = 'none';
    ctx.fillStyle = 'rgba(12, 13, 16, 0.85)';
    const seams = [bands.cam, bands.hud, bands.game]
      .filter((band): band is { y: number; h: number } => Boolean(band) && band!.y > 0)
      .map((band) => band.y);
    for (const y of seams) ctx.fillRect(0, y - 2, width, 4);
  } else if (state.layoutMode === 'blur_fit') {
    // The whole picture. A source that already has the output's shape fills the
    // frame exactly and goes out as it is; any other shape is fitted whole, and
    // only the space it leaves shows a blurred fill of itself, dimmed a little
    // (to 0.8) so the picture still leads without the fill going grey.
    const exact = fillsFrame(sourceW, sourceH, state.aspect);
    const fgScale = Math.min(width / Math.max(1, sourceW), height / Math.max(1, sourceH));
    const fgW = exact ? width : sourceW * fgScale;
    const fgH = exact ? height : sourceH * fgScale;
    const fgX = (width - fgW) / 2;
    const fgY = (height - fgH) / 2;
    if (!exact) {
      ctx.save();
      if ('filter' in ctx) {
        const backdropBlur = 26 * (options.filterScale ?? 1);
        ctx.filter = `${filterString === 'none' ? '' : `${filterString} `}blur(${backdropBlur.toFixed(2)}px) brightness(0.8)`.trim();
      }
      drawCoverSourceRect(
        ctx,
        source,
        sourceW,
        sourceH,
        { x: 0, y: 0, w: 1, h: 1 },
        -30,
        -30,
        width + 60,
        height + 60,
        1,
        { dx: 0, dy: 0 },
      );
      ctx.restore();
    }

    if ('filter' in ctx) {
      ctx.filter = filterString;
    }
    drawCoverSourceRect(
      ctx,
      source,
      sourceW,
      sourceH,
      { x: 0, y: 0, w: 1, h: 1 },
      fgX,
      fgY,
      fgW,
      fgH,
      gameZoom,
      gameShake,
    );
  } else if (state.layoutMode === 'pip_corner') {
    drawCoverSourceRect(
      ctx,
      source,
      sourceW,
      sourceH,
      state.gameRect,
      0,
      0,
      width,
      height,
      gameZoom,
      gameShake,
    );
    const { x: pipX, y: pipY, w: pipW, h: pipH } = pipCornerBox(state.pipScale, width, height);

    ctx.save();
    drawRoundedRectPath(ctx, pipX, pipY, pipW, pipH, Math.round(width * 0.02));
    ctx.clip();
    drawCoverSourceRect(
      ctx,
      source,
      sourceW,
      sourceH,
      state.camRect,
      pipX,
      pipY,
      pipW,
      pipH,
      camZoom,
      camShake,
    );
    ctx.restore();

    ctx.save();
    if ('filter' in ctx) ctx.filter = 'none';
    ctx.strokeStyle = withAlpha(highlightOf(state.captions.highlightColor), 0.9);
    ctx.lineWidth = Math.max(3, Math.round(width * 0.004));
    drawRoundedRectPath(ctx, pipX, pipY, pipW, pipH, Math.round(width * 0.02));
    ctx.stroke();
    ctx.restore();
  } else {
    // 'fill_crop'
    drawCoverSourceRect(
      ctx,
      source,
      sourceW,
      sourceH,
      state.gameRect,
      0,
      0,
      width,
      height,
      gameZoom,
      gameShake,
    );
  }

  if ('filter' in ctx) {
    ctx.filter = 'none';
  }
  for (const { color, mode, alpha } of lookTints(state.colorLook)) {
    ctx.save();
    ctx.globalCompositeOperation = mode;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // Transitions and the picture finish cover every layout band but sit under
  // all text and sticker layers, so words never slide, blur or flash.
  if (transition) {
    applyMotionTransition(ctx, memory, transition, width, height, frameIndex);
  }
  const fps = state.fps || 30;
  const highlight = state.captions.highlightColor;
  drawFx(ctx, width, height, state.effects, outputTime, fps, 'picture', highlight, options.filterScale);
  const vignette = clamp(state.adjust?.vignette ?? 0, 0, 1);
  if (vignette > 0) drawVignette(ctx, width, height, vignette);
  const grain = clamp(state.adjust?.grain ?? 0, 0, 1);
  if (grain > 0) drawGrain(ctx, memory, width, height, grain, frameIndex);
  if (transition && holdReady && memory.hold) {
    drawTransition(ctx, transition.kind, memory.hold.canvas, width, height, transition.p, options.filterScale);
  } else if (transition?.kind === 'flash_cut') {
    ctx.save();
    ctx.fillStyle = `rgba(255, 255, 255, ${(0.7 * (1 - transition.eased)).toFixed(3)})`;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }

  // A held transition into the next segment takes this picture away, not the text and
  // stickers drawn next, which may no longer be on screen by then.
  memory.pictureSegmentId = null;
  const following = state.segments[mapping.segmentIndex + 1];
  if (mapping.segment && needsHold(following?.transitionIn) && canvasMatches(ctx, width, height)) {
    memory.picture = sizedLayer(memory.picture, width, height);
    if (memory.picture) {
      copyInto(memory.picture, ctx.canvas);
      memory.pictureSegmentId = mapping.segment.id;
      memory.pictureTime = outputTime;
    }
  }

  // Freeze frame subtle treatment
  if (mapping.isFrozen) {
    ctx.fillStyle = withAlpha(highlightOf(state.captions.highlightColor), 0.08);
    ctx.fillRect(0, 0, width, height);
    ctx.strokeStyle = withAlpha(highlightOf(state.captions.highlightColor), 0.85);
    ctx.lineWidth = Math.max(4, Math.round(width * 0.006));
    ctx.strokeRect(
      ctx.lineWidth / 2,
      ctx.lineWidth / 2,
      width - ctx.lineWidth,
      height - ctx.lineWidth,
    );
  }

  // Stickers
  for (const sticker of state.stickers) {
    if (outputTime < sticker.start || outputTime > sticker.end) continue;
    const img = options.stickersMap?.get(sticker.id);
    if (!img || !img.complete || img.naturalWidth === 0) continue;
    const drawW = width * clamp(sticker.scale, 0.08, 0.65);
    const drawH = drawW * (img.naturalHeight / Math.max(1, img.naturalWidth));
    const drawX = clamp(sticker.x, 0, 1) * width - drawW / 2;
    const drawY = clamp(sticker.y, 0, 1) * height - drawH / 2;
    ctx.drawImage(img, drawX, drawY, drawW, drawH);
  }

  if (state.chatBurstAt !== null) drawChatBurst(ctx, width, height, outputTime - state.chatBurstAt);

  // Callouts
  for (const eff of state.effects) {
    if (eff.type !== 'callout') continue;
    if (outputTime < eff.start || outputTime > eff.start + eff.duration) continue;
    const label = (eff.label || 'CLUTCH').trim().toUpperCase();
    const scaleFactor = width / 1080;
    const badgeFontSize = Math.round(44 * scaleFactor);
    ctx.save();
    ctx.direction = flowOf(label);
    ctx.font = `800 ${badgeFontSize}px ${FONT_STACK}`;
    const textW = ctx.measureText(label).width;
    const padX = 30 * scaleFactor;
    const padY = 16 * scaleFactor;
    const boxW = textW + padX * 2;
    const boxH = badgeFontSize + padY * 2;
    const boxX = (width - boxW) / 2;
    const boxY = height * 0.16;

    ctx.fillStyle = highlightOf(state.captions.highlightColor);
    drawRoundedRectPath(ctx, boxX, boxY, boxW, boxH, 8 * scaleFactor);
    ctx.fill();

    ctx.fillStyle = inkFor(highlightOf(state.captions.highlightColor));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, width / 2, boxY + boxH / 2);
    ctx.restore();
  }

  drawFx(ctx, width, height, state.effects, outputTime, fps, 'over', highlight, options.filterScale);

  const headline = state.hookHeadline?.trim() ?? '';
  // An edit that opens on a hook has it over the hook. Any other has it all the way through.
  if (headline && (!state.segments.some(isHookSegment) || (mapping.segment && isHookSegment(mapping.segment)))) {
    drawHeadline(ctx, width, height, headline, headlineSpot(state, width, height));
  }

  // Captions (safe-zoned)
  drawCaptions(ctx, width, height, state, outputTime);

  // Flash overlay
  for (const eff of state.effects) {
    if (eff.type !== 'flash') continue;
    const end = eff.start + eff.duration;
    if (outputTime >= eff.start && outputTime <= end && eff.duration > 0.01) {
      const p = (outputTime - eff.start) / eff.duration;
      const alpha = clamp((1 - p) * eff.intensity * 0.72, 0, 0.85);
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha.toFixed(3)})`;
      ctx.fillRect(0, 0, width, height);
    }
  }

  // Optional safe zone overlay lines in preview
  if (options.showGuides && height >= width) {
    const safeLeft = width * CAPTION_SAFE_ZONE.leftRatio;
    const safeRight = width * CAPTION_SAFE_ZONE.rightRatio;
    const safeTop = height * CAPTION_SAFE_ZONE.topRatio;
    const safeBottom = height * CAPTION_SAFE_ZONE.bottomRatio;
    ctx.save();
    ctx.strokeStyle = 'rgba(185, 162, 255, 0.45)';
    ctx.setLineDash([12, 10]);
    ctx.lineWidth = Math.max(2, Math.round(width * 0.002));
    ctx.strokeRect(safeLeft, safeTop, safeRight - safeLeft, safeBottom - safeTop);
    ctx.restore();
  }

  ctx.restore();
}

/**
 * The largest centred square inside the Cam box of one source frame, drawn at
 * size × size. The caller encodes it (for example as a PNG emote).
 */
export function renderCamEmote(
  video: CanvasImageSource,
  vw: number,
  vh: number,
  camRect: NormalizedRect,
  size = 112,
): HTMLCanvasElement {
  const side = Math.max(1, Math.round(size));
  const canvas = document.createElement('canvas');
  canvas.width = side;
  canvas.height = side;
  const ctx = canvas.getContext('2d');
  if (!ctx || vw <= 0 || vh <= 0) return canvas;

  const left = clamp(camRect.x, 0, 1) * vw;
  const top = clamp(camRect.y, 0, 1) * vh;
  const right = Math.min(vw, left + clamp(camRect.w, 0, 1) * vw);
  const bottom = Math.min(vh, top + clamp(camRect.h, 0, 1) * vh);
  const square = Math.min(right - left, bottom - top);
  if (square < 1) return canvas;

  const sx = left + (right - left - square) / 2;
  const sy = top + (bottom - top - square) / 2;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(video, sx, sy, square, square, 0, 0, side, side);
  return canvas;
}
