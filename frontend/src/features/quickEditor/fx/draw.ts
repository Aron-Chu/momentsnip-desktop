import { highlightOf, inkFor } from '../colour.js';
import { flowOf, wordsOf, wrapWords } from '../textFlow.js';
import { fxSpec } from './catalog.js';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Surface = HTMLCanvasElement | OffscreenCanvas;

export const FX_FONT = '"Archivo Variable", "Archivo", "Segoe UI", Arial, sans-serif';

/** What one effect knows about the frame it is drawn on. Sizes are in output pixels at any canvas size. */
type Env = {
  ctx: Ctx;
  w: number;
  h: number;
  /** The shorter side, which everything drawn is sized from. */
  u: number;
  /** 0 to 1 through the effect. */
  p: number;
  /** Seconds since it started. */
  t: number;
  seconds: number;
  /** 0 to 1. */
  a: number;
  /** Rises at the start and falls at the end. */
  env: number;
  frame: number;
  label: string;
  color: string;
  /** A copy of the picture as it is now. */
  copy: () => Surface;
  /** Blur radii ignore the canvas transform, so they are scaled by hand. */
  blur: (px: number) => string;
};

const TAU = Math.PI * 2;
const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const out3 = (p: number) => 1 - (1 - clamp01(p)) ** 3;
const inOut = (p: number) => (p < 0.5 ? 2 * p * p : 1 - (-2 * p + 2) ** 2 / 2);
const backOut = (p: number) => 1 + 2.7 * (clamp01(p) - 1) ** 3 + 1.7 * (clamp01(p) - 1) ** 2;
const mix = (a: number, b: number, p: number) => a + (b - a) * p;

/** The same number every time for the same seed, so the preview and the export agree. */
export function noise(seed: number): number {
  let t = (Math.imul(seed | 0, 0x9e3779b1) + 0x6d2b79f5) >>> 0;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
/** Smooth wandering between -1 and 1. */
function wander(t: number, seed: number): number {
  const i = Math.floor(t);
  const f = t - i;
  return mix(noise(i + seed * 101), noise(i + 1 + seed * 101), f * f * (3 - 2 * f)) * 2 - 1;
}

/** Redraws the picture moved, scaled and turned about its middle. The scale is raised just enough that no edge shows. */
function camera(e: Env, scale: number, dx = 0, dy = 0, turn = 0, filter = 'none'): void {
  const { ctx, w, h } = e;
  const still = e.copy();
  const s = Math.abs(Math.sin(turn));
  const c = Math.abs(Math.cos(turn));
  const cover = Math.max((w * c + h * s + 2 * Math.abs(dx)) / w, (w * s + h * c + 2 * Math.abs(dy)) / h);
  const k = Math.max(scale, cover);
  ctx.save();
  ctx.translate(w / 2 + dx, h / 2 + dy);
  ctx.rotate(turn);
  ctx.scale(k, k);
  if (filter !== 'none') {
    // The sharp copy goes under the blurred one, so a blur never lets the edge of the frame go see-through.
    ctx.drawImage(still, -w / 2, -h / 2, w, h);
    ctx.filter = filter;
  }
  ctx.drawImage(still, -w / 2, -h / 2, w, h);
  ctx.restore();
}

/** Redraws the picture through a filter, faded in by `alpha`. */
function filtered(e: Env, filter: string, alpha: number, mode: GlobalCompositeOperation = 'source-over'): void {
  if (alpha <= 0.004) return;
  const still = e.copy();
  e.ctx.save();
  e.ctx.globalAlpha = clamp01(alpha);
  e.ctx.globalCompositeOperation = mode;
  e.ctx.filter = filter;
  e.ctx.drawImage(still, 0, 0, e.w, e.h);
  e.ctx.restore();
}

function fill(e: Env, style: string | CanvasGradient, alpha = 1, mode: GlobalCompositeOperation = 'source-over'): void {
  if (alpha <= 0.004) return;
  e.ctx.save();
  e.ctx.globalAlpha = clamp01(alpha);
  e.ctx.globalCompositeOperation = mode;
  e.ctx.fillStyle = style;
  e.ctx.fillRect(0, 0, e.w, e.h);
  e.ctx.restore();
}

/** Clear in the middle, `edge` outside. */
function around(e: Env, inner: number, outer: number, edge: string): CanvasGradient {
  const g = e.ctx.createRadialGradient(e.w / 2, e.h / 2, e.u * inner, e.w / 2, e.h / 2, e.u * outer);
  g.addColorStop(0, 'rgba(0,0,0,0)');
  g.addColorStop(1, edge);
  return g;
}

/** Draws the picture blurred, then puts the sharp picture back inside `shape`. */
function sharpInside(e: Env, blurPx: number, shape: (ctx: Ctx) => void): void {
  const still = e.copy();
  e.ctx.save();
  e.ctx.filter = e.blur(blurPx);
  e.ctx.drawImage(still, 0, 0, e.w, e.h);
  e.ctx.filter = 'none';
  e.ctx.beginPath();
  shape(e.ctx);
  e.ctx.clip();
  e.ctx.drawImage(still, 0, 0, e.w, e.h);
  e.ctx.restore();
}

/**
 * Draws shapes on a spare canvas and puts them down blurred, all in one go. The spare one is a little
 * bigger than the picture, so a shape over the edge doesn't fade there.
 */
function softShapes(e: Env, blurPx: number, shapes: (ctx: Ctx) => void): void {
  const k = e.ctx.canvas.width / e.w;
  const room = blurPx * 3 * (e.u / 1080);
  const layer = scratch('shapes', Math.ceil((e.w + room * 2) * k), Math.ceil((e.h + room * 2) * k));
  if (!layer) return;
  layer.ctx.save();
  layer.ctx.scale(k, k);
  layer.ctx.translate(room, room);
  shapes(layer.ctx);
  layer.ctx.restore();
  e.ctx.filter = e.blur(blurPx);
  e.ctx.drawImage(layer.canvas, -room, -room, layer.canvas.width / k, layer.canvas.height / k);
  e.ctx.filter = 'none';
}

/** Gray, then two colors: `dark` lifts the shadows and `light` holds the highlights down. */
function duotone(e: Env, dark: string, light: string): void {
  const still = e.copy();
  const { ctx, w, h } = e;
  ctx.save();
  ctx.globalAlpha = clamp01(e.a * Math.min(1, e.env * 1.2));
  ctx.filter = 'grayscale(1) contrast(1.15)';
  ctx.drawImage(still, 0, 0, w, h);
  ctx.filter = 'none';
  ctx.globalCompositeOperation = 'multiply';
  ctx.fillStyle = light;
  ctx.fillRect(0, 0, w, h);
  ctx.globalCompositeOperation = 'lighten';
  ctx.fillStyle = dark;
  ctx.fillRect(0, 0, w, h);
  ctx.restore();
}

function channelSplit(e: Env, shift: number): void {
  if (Math.abs(shift) < 0.5) return;
  const { ctx, w, h } = e;
  const still = e.copy();
  ctx.save();
  // Brighter where the copies disagree: red pulled one way, blue the other, over the untouched picture.
  ctx.globalCompositeOperation = 'lighten';
  ctx.globalAlpha = 0.85;
  ctx.filter = 'sepia(1) saturate(12) hue-rotate(-50deg) brightness(0.72)';
  ctx.drawImage(still, shift, 0, w, h);
  ctx.filter = 'sepia(1) saturate(12) hue-rotate(150deg) brightness(0.72)';
  ctx.drawImage(still, -shift, 0, w, h);
  ctx.restore();
}

function slices(e: Env, count: number, reach: number, seed: number): void {
  const { ctx, w, h } = e;
  const still = e.copy();
  const kx = still.width / w;
  const ky = still.height / h;
  for (let i = 0; i < count; i += 1) {
    const sh = h * (0.015 + noise(seed + i * 3) * 0.06);
    const y = noise(seed + i * 3 + 1) * (h - sh);
    const x = (noise(seed + i * 3 + 2) - 0.5) * 2 * reach;
    // Both halves are drawn, so the slice wraps round instead of leaving a gap.
    for (const wrap of [0, x > 0 ? -w : w]) ctx.drawImage(still, 0, y * ky, w * kx, sh * ky, x + wrap, y, w, sh);
  }
}

function pixels(e: Env, block: number, box?: { x: number; y: number; w: number; h: number }): void {
  if (block < 2) return;
  const { ctx, w, h } = e;
  const small = scratch('pixels', Math.max(1, Math.round(w / block)), Math.max(1, Math.round(h / block)));
  if (!small) return;
  small.ctx.imageSmoothingEnabled = true;
  small.ctx.drawImage(ctx.canvas, 0, 0, small.canvas.width, small.canvas.height);
  ctx.save();
  if (box) {
    ctx.beginPath();
    ctx.rect(box.x, box.y, box.w, box.h);
    ctx.clip();
  }
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small.canvas, 0, 0, w, h);
  ctx.restore();
}

function lines(e: Env, gap: number, alpha: number): void {
  e.ctx.save();
  e.ctx.fillStyle = `rgba(0,0,0,${alpha.toFixed(3)})`;
  for (let y = 0; y < e.h; y += gap) e.ctx.fillRect(0, y, e.w, gap * 0.45);
  e.ctx.restore();
}

function speckle(e: Env, alpha: number): void {
  if (alpha <= 0.004) return;
  const tile = noiseTile();
  if (!tile) return;
  const { ctx, w, h } = e;
  ctx.save();
  ctx.globalAlpha = clamp01(alpha);
  ctx.imageSmoothingEnabled = false;
  const size = e.u * 0.45;
  const ox = -noise(e.frame * 7) * size;
  const oy = -noise(e.frame * 7 + 1) * size;
  for (let y = oy; y < h; y += size) for (let x = ox; x < w; x += size) ctx.drawImage(tile, x, y, size, size);
  ctx.restore();
}

/** Falling or rising pieces. Each has its own lane, speed and size, and comes in from outside the frame. */
function pieces(
  e: Env, count: number, dir: 1 | -1, speed: number,
  draw: (ctx: Ctx, size: number, i: number, turn: number) => void, sway = 0.04,
): void {
  const { ctx, w, h, u, t } = e;
  const alpha = Math.min(1, t / 0.25, (e.seconds - t) / 0.35);
  for (let i = 0; i < count; i += 1) {
    const r = noise(i * 5 + 11);
    const size = u * (0.012 + r * 0.02);
    const travel = h + size * 8;
    const at = (noise(i * 5 + 12) + (t * speed * (0.6 + r * 0.8) * u) / travel) % 1;
    const y = dir === 1 ? at * travel - size * 4 : h - at * travel + size * 4;
    const x = noise(i * 5 + 13) * w + Math.sin(t * (1 + r * 2) + i) * w * sway;
    ctx.save();
    ctx.globalAlpha = clamp01(alpha);
    ctx.translate(x, y);
    draw(ctx, size, i, t * (1 + r * 3) + i);
    ctx.restore();
  }
}

function heart(ctx: Ctx, s: number): void {
  ctx.beginPath();
  ctx.moveTo(0, s * 0.9);
  ctx.bezierCurveTo(-s * 1.5, -s * 0.1, -s * 0.8, -s * 1.1, 0, -s * 0.4);
  ctx.bezierCurveTo(s * 0.8, -s * 1.1, s * 1.5, -s * 0.1, 0, s * 0.9);
  ctx.closePath();
}

export function star(ctx: Ctx, x: number, y: number, points: number, outer: number, inner: number, turn = -Math.PI / 2): void {
  for (let i = 0; i < points * 2; i += 1) {
    const r = i % 2 ? inner : outer;
    const angle = turn + (i * Math.PI) / points;
    if (i) ctx.lineTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
    else ctx.moveTo(x + Math.cos(angle) * r, y + Math.sin(angle) * r);
  }
  ctx.closePath();
}

function box(ctx: Ctx, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2));
}

/* ---------- Words ---------- */

const PAPER = '#f8f9fb';
const INK = '#0c0d10';

/** Wraps to at most `rows` lines and shrinks until they fit. Returns the size used. */
function fit(ctx: Ctx, text: string, weight: number, size: number, width: number, rows: number): { size: number; lines: string[] } {
  const words = wordsOf(text);
  for (let px = size; ; px *= 0.92) {
    ctx.font = `${weight} ${px}px ${FX_FONT}`;
    const out = wrapWords(words, width, (line) => ctx.measureText(line).width);
    if ((out.length <= rows && out.every((l) => ctx.measureText(l).width <= width)) || px < size * 0.25) {
      return { size: px, lines: out.slice(0, rows) };
    }
  }
}

function words(e: Env, rows: string[], size: number, x: number, y: number, fillStyle: string, stroke = true): void {
  const { ctx } = e;
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  rows.forEach((row, i) => {
    const at = y + (i - (rows.length - 1) / 2) * size * 1.06;
    if (stroke) {
      ctx.lineWidth = size * 0.13;
      ctx.strokeStyle = '#090a0d';
      ctx.strokeText(row, x, at);
    }
    ctx.fillStyle = fillStyle;
    ctx.fillText(row, x, at);
  });
}

/** Words on a card, sized to them, about (x, y). */
function card(e: Env, text: string, o: { size: number; width: number; rows: number; x: number; y: number; bg: string; ink: string; weight?: number; r?: number }): void {
  const { ctx } = e;
  const f = fit(ctx, text, o.weight ?? 800, o.size, o.width, o.rows);
  const tw = Math.max(...f.lines.map((l) => ctx.measureText(l).width));
  const padX = f.size * 0.55;
  const padY = f.size * 0.38;
  const bh = f.lines.length * f.size * 1.06 + padY * 2;
  ctx.fillStyle = o.bg;
  box(ctx, o.x - tw / 2 - padX, o.y - bh / 2, tw + padX * 2, bh, o.r ?? f.size * 0.18);
  ctx.fill();
  ctx.textAlign = 'center';
  words(e, f.lines, f.size, o.x, o.y, o.ink, false);
}

/** Text shows for the whole effect: quick in, quick out, and never so quick it can't be read. */
const textAlpha = (e: Env) => clamp01(Math.min(1, e.t / 0.12, (e.seconds - e.t) / 0.16));

/* ---------- The effects ---------- */

type Draw = (e: Env) => void;

const PICTURE: Record<string, Draw> = {
  push_in: (e) => camera(e, 1 + 0.5 * e.a * inOut(e.p)),
  pull_out: (e) => camera(e, 1 + 0.5 * e.a * (1 - inOut(e.p))),
  crash_zoom: (e) => {
    const go = out3(e.p / 0.3);
    const back = e.p > 0.75 ? (1 - e.p) / 0.25 : 1;
    camera(e, 1 + 0.9 * e.a * go * back, 0, 0, 0, go < 0.95 ? e.blur(14 * (1 - go)) : 'none');
  },
  pulse: (e) => camera(e, 1 + 0.16 * e.a * Math.exp(-6 * (e.t % 0.5)) * Math.min(1, (e.seconds - e.t) / 0.2)),
  heartbeat: (e) => {
    const b = e.t % 1;
    camera(e, 1 + 0.2 * e.a * (Math.exp(-(((b - 0.1) / 0.07) ** 2)) + 0.65 * Math.exp(-(((b - 0.32) / 0.08) ** 2))));
  },
  bounce: (e) => camera(e, 1 + 0.35 * e.a * Math.abs(Math.cos(e.p * Math.PI * 2.5)) * (1 - e.p) ** 2),
  sway: (e) => camera(e, 1.02, 0, 0, Math.sin(e.t * 2.4) * 0.09 * e.a * e.env),
  tilt_snap: (e) => camera(e, 1.02, 0, 0, 0.22 * e.a * (e.p < 0.35 ? out3(e.p / 0.35) : 1 - backOut((e.p - 0.35) / 0.65))),
  spin_in: (e) => camera(e, 1 + 0.5 * (1 - out3(e.p)), 0, 0, -1.1 * e.a * (1 - out3(e.p)), e.p < 0.5 ? e.blur(10 * (1 - e.p * 2)) : 'none'),
  drift: (e) => camera(e, 1 + 0.2 * e.a * e.env, (e.p - 0.5) * e.w * 0.16 * e.a * e.env),
  handheld: (e) => {
    const k = e.a * e.env;
    camera(e, 1 + 0.05 * k, wander(e.t * 1.7, 1) * e.u * 0.03 * k, wander(e.t * 1.9, 2) * e.u * 0.03 * k, wander(e.t * 1.3, 3) * 0.02 * k);
  },
  quake: (e) => {
    const k = e.a * (1 - e.p) ** 1.4;
    camera(e, 1.02, wander(e.t * 24, 4) * e.u * 0.07 * k, wander(e.t * 27, 5) * e.u * 0.07 * k, wander(e.t * 19, 6) * 0.05 * k);
  },
  jolt: (e) => camera(e, 1.02, 0, -Math.sin(Math.min(1, e.p * 1.6) * Math.PI) * e.h * 0.09 * e.a + (e.p > 0.62 ? Math.sin((e.p - 0.62) * 26) * e.h * 0.012 * (1 - e.p) * e.a : 0)),
  smear: (e) => camera(e, 1, (1 - out3(e.p)) * e.w * 0.3 * e.a, 0, 0, e.p < 0.7 ? e.blur(18 * (1 - e.p / 0.7)) : 'none'),

  blur_in: (e) => filtered(e, e.blur(34 * e.a * (1 - out3(e.p)) + 0.01), e.p < 0.97 ? 1 : 0),
  blur_out: (e) => filtered(e, e.blur(34 * e.a * e.p * e.p + 0.01), 1),
  soft_edges: (e) => {
    const still = e.copy();
    const soft = scratch('soft', e.ctx.canvas.width, e.ctx.canvas.height);
    if (!soft) return;
    const k = soft.canvas.width / e.w;
    soft.ctx.save();
    soft.ctx.globalCompositeOperation = 'copy';
    soft.ctx.filter = e.blur(18 * e.a + 4);
    soft.ctx.drawImage(still, 0, 0);
    soft.ctx.filter = 'none';
    soft.ctx.globalCompositeOperation = 'destination-in';
    const g = soft.ctx.createRadialGradient(e.w * k / 2, e.h * k / 2, e.u * 0.24 * k, e.w * k / 2, e.h * k / 2, e.u * 0.72 * k);
    g.addColorStop(0, 'rgba(0,0,0,0)');
    g.addColorStop(1, '#000');
    soft.ctx.fillStyle = g;
    soft.ctx.fillRect(0, 0, soft.canvas.width, soft.canvas.height);
    soft.ctx.restore();
    e.ctx.save();
    e.ctx.globalAlpha = e.env;
    e.ctx.drawImage(soft.canvas, 0, 0, e.w, e.h);
    e.ctx.restore();
  },
  tilt_shift: (e) => {
    const band = e.h * mix(0.5, 0.17, e.a * e.env);
    // Two passes with a narrower band inside, so the blur grows instead of starting at a line.
    sharpInside(e, 6, (c) => c.rect(0, e.h / 2 - band * 0.75, e.w, band * 1.5));
    sharpInside(e, 16, (c) => c.rect(0, e.h / 2 - band * 1.1, e.w, band * 2.2));
    filtered(e, 'saturate(1.3) contrast(1.06)', e.env * 0.8);
  },
  spotlight: (e) => fill(e, around(e, mix(0.5, 0.2, e.env), mix(0.95, 0.5, e.env), 'rgba(4,4,8,1)'), 0.9 * e.a * e.env),
  magnify: (e) => {
    const still = e.copy();
    const r = e.u * 0.27 * backOut(Math.min(1, e.env * 1.2));
    if (r < 2) return;
    const { ctx } = e;
    const k = 1.35 + e.a;
    ctx.save();
    ctx.beginPath();
    ctx.arc(e.w / 2, e.h / 2, r, 0, TAU);
    ctx.clip();
    ctx.translate(e.w / 2, e.h / 2);
    ctx.scale(k, k);
    ctx.drawImage(still, -e.w / 2, -e.h / 2, e.w, e.h);
    ctx.restore();
    ctx.save();
    ctx.beginPath();
    ctx.arc(e.w / 2, e.h / 2, r, 0, TAU);
    ctx.lineWidth = e.u * 0.012;
    ctx.strokeStyle = PAPER;
    ctx.shadowColor = 'rgba(0,0,0,.6)';
    ctx.shadowBlur = e.u * 0.03;
    ctx.stroke();
    ctx.restore();
  },
  zoom_blur: (e) => {
    const still = e.copy();
    const reach = 0.32 * e.a * (1 - out3(e.p));
    if (reach < 0.004) return;
    e.ctx.save();
    for (let i = 1; i <= 10; i += 1) {
      const k = 1 + (reach * i) / 10;
      e.ctx.globalAlpha = 1 / (i + 1);
      e.ctx.drawImage(still, (e.w * (1 - k)) / 2, (e.h * (1 - k)) / 2, e.w * k, e.h * k);
    }
    e.ctx.restore();
  },
  dream: (e) => {
    filtered(e, `${e.blur(20)} brightness(1.15) saturate(1.2)`, 0.75 * e.a * e.env, 'screen');
    fill(e, '#ffd9ec', 0.14 * e.a * e.env, 'soft-light');
  },

  light_leak: (e) => {
    const x = mix(-0.3, 1.3, e.p) * e.w;
    for (const [hue, off, size] of [['255,120,40', 0, 0.8], ['255,60,110', 0.25, 0.6], ['255,214,120', -0.2, 0.45]] as const) {
      const g = e.ctx.createRadialGradient(x + off * e.w, e.h * (0.25 + off), 0, x + off * e.w, e.h * (0.25 + off), e.h * size);
      g.addColorStop(0, `rgba(${hue},.85)`);
      g.addColorStop(1, `rgba(${hue},0)`);
      fill(e, g, e.a * e.env, 'screen');
    }
  },
  sheen: (e) => {
    const x = mix(-0.5, 1.5, inOut(e.p)) * e.w;
    const g = e.ctx.createLinearGradient(x - e.u * 0.22, 0, x + e.u * 0.22, e.u * 0.2);
    g.addColorStop(0, 'rgba(255,255,255,0)');
    g.addColorStop(0.5, 'rgba(255,255,255,.8)');
    g.addColorStop(1, 'rgba(255,255,255,0)');
    fill(e, g, e.a, 'soft-light');
    fill(e, g, e.a * 0.35, 'screen');
  },
  glow: (e) => filtered(e, `contrast(1.7) brightness(0.8) ${e.blur(26)}`, 1.1 * e.a * e.env, 'screen'),
  flare: (e) => {
    const x = mix(0.15, 0.8, e.p) * e.w;
    const y = e.h * 0.2;
    const spot = (px: number, py: number, r: number, rgb: string, al: number) => {
      const g = e.ctx.createRadialGradient(px, py, 0, px, py, r);
      g.addColorStop(0, `rgba(${rgb},${al})`);
      g.addColorStop(1, `rgba(${rgb},0)`);
      fill(e, g, e.a * 1.3 * e.env, 'screen');
    };
    spot(x, y, e.u * 0.6, '255,226,170', 1);
    spot(x, y, e.u * 0.14, '255,255,245', 1);
    for (const [k, r] of [[0.5, 0.07], [0.9, 0.12], [1.35, 0.05], [1.7, 0.17]]) {
      spot(mix(x, e.w - x, k * 0.6), mix(y, e.h - y, k * 0.6), e.u * r, '150,220,255', 0.4);
    }
  },
  god_rays: (e) => {
    const { ctx } = e;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    softShapes(e, 12, (rays) => {
      rays.globalCompositeOperation = 'screen';
      rays.fillStyle = '#ffe9bd';
      for (let i = 0; i < 7; i += 1) {
        const angle = -0.75 + i * 0.25 + Math.sin(e.t * 0.8 + i * 2) * 0.05;
        const spread = 0.03 + noise(i + 40) * 0.05;
        rays.globalAlpha = clamp01(e.a * e.env * (0.35 + 0.35 * Math.sin(e.t * 1.6 + i * 1.7)));
        rays.beginPath();
        rays.moveTo(e.w * 0.62, -e.h * 0.08);
        rays.lineTo(e.w * 0.62 + Math.tan(angle - spread) * e.h * 1.2, e.h * 1.1);
        rays.lineTo(e.w * 0.62 + Math.tan(angle + spread) * e.h * 1.2, e.h * 1.1);
        rays.fill();
      }
    });
    ctx.restore();
  },
  party: (e) => {
    const hue = (e.t * 90) % 360;
    const g = e.ctx.createLinearGradient(0, 0, e.w, e.h);
    g.addColorStop(0, `hsl(${hue} 90% 55%)`);
    g.addColorStop(0.5, `hsl(${(hue + 110) % 360} 90% 50%)`);
    g.addColorStop(1, `hsl(${(hue + 230) % 360} 90% 55%)`);
    fill(e, g, 1.2 * e.a * e.env, 'soft-light');
    fill(e, g, 0.3 * e.a * e.env, 'screen');
  },

  rgb_split: (e) => channelSplit(e, e.w * 0.035 * e.a * (1 - e.p) * (0.6 + 0.4 * Math.sin(e.t * 40))),
  signal_loss: (e) => {
    if (e.p > 0.92) return;
    channelSplit(e, e.w * 0.018 * e.a);
    slices(e, 9, e.w * 0.35 * e.a * (1 - e.p * 0.6), Math.floor(e.t * 14) * 31);
  },
  tape: (e) => {
    filtered(e, `${e.blur(1.6)} saturate(1.35) contrast(0.94) brightness(1.04)`, e.env);
    channelSplit(e, e.w * 0.008 * e.a * e.env);
    slices(e, 2, e.w * 0.02 * e.a * e.env, Math.floor(e.t * 8) * 17);
    lines(e, Math.max(3, e.h / 320), 0.18 * e.env);
    speckle(e, 0.09 * e.env);
  },
  tracking: (e) => {
    const { ctx, w, h } = e;
    const still = e.copy();
    const kx = still.width / w;
    const ky = still.height / h;
    const top = mix(-0.25, 1.05, e.p) * h;
    const rows = 14;
    const rh = (h * 0.2) / rows;
    for (let i = 0; i < rows; i += 1) {
      const y = top + i * rh;
      if (y < 0 || y + rh > h) continue;
      const x = (Math.sin((i / rows) * Math.PI) * 0.2 + (noise(e.frame * 13 + i) - 0.5) * 0.1) * w * e.a * 1.4;
      ctx.drawImage(still, 0, y * ky, w * kx, rh * ky, x, y, w, rh);
      ctx.drawImage(still, 0, y * ky, w * kx, rh * ky, x - w, y, w, rh);
      ctx.fillStyle = `rgba(255,255,255,${(noise(e.frame * 5 + i) * 0.3 * e.a).toFixed(3)})`;
      ctx.fillRect(noise(i + e.frame) * w, y, w * 0.35, rh * 0.5);
    }
  },
  pixelate: (e) => pixels(e, e.u * 0.07 * e.a * Math.sin(Math.PI * Math.min(1, e.p * 1.05))),
  censor: (e) => pixels(e, e.u * 0.06 * (0.6 + e.a * 0.6), { x: e.w * 0.24, y: e.h * 0.36, w: e.w * 0.52, h: e.h * 0.22 }),
  scanlines: (e) => {
    lines(e, Math.max(4, e.h / 240), 0.5 * e.a * e.env);
    fill(e, around(e, 0.45, 1.05, 'rgba(0,0,0,.8)'), 0.7 * e.a * e.env);
  },
  static: (e) => speckle(e, 0.75 * e.a * Math.sin(Math.PI * e.p)),
  invert: (e) => filtered(e, 'invert(1)', e.p < 0.85 ? e.a : 0),

  mono: (e) => filtered(e, 'grayscale(1) contrast(1.18)', e.a * Math.min(1, e.env * 1.4)),
  color_pop: (e) => filtered(e, `saturate(${(1 + 1.9 * e.a).toFixed(2)}) contrast(1.1)`, Math.sin(Math.PI * Math.sqrt(e.p))),
  duo_violet: (e) => duotone(e, '#2a1b5e', '#ffeeda'),
  duo_ember: (e) => duotone(e, '#1b1210', '#ff9c4d'),
  night_scope: (e) => {
    duotone(e, '#04150a', '#8dff9a');
    speckle(e, 0.16 * e.env);
    fill(e, around(e, 0.34, 0.6, '#000'), e.env);
  },
  heat: (e) => {
    filtered(e, 'saturate(1.5) contrast(1.25)', e.a * e.env);
    fill(e, '#ff4d12', 0.75 * e.a * e.env, 'soft-light');
    const g = e.ctx.createLinearGradient(0, e.h, 0, e.h * 0.35);
    g.addColorStop(0, 'rgba(255,170,40,.8)');
    g.addColorStop(1, 'rgba(255,60,10,0)');
    fill(e, g, 0.65 * e.a * e.env, 'screen');
  },
  freeze_blue: (e) => {
    filtered(e, 'saturate(0.45) brightness(1.08)', e.a * e.env);
    fill(e, '#2c8cff', 0.6 * e.a * e.env, 'soft-light');
    fill(e, around(e, 0.4, 0.95, 'rgba(214,240,255,.95)'), 0.6 * e.a * e.env);
  },
  ink_lines: (e) => {
    const { ctx, w, h } = e;
    const still = e.copy();
    const edge = scratch('edge', still.width, still.height);
    if (!edge) return;
    const step = Math.max(1, still.width / 420);
    // The picture minus itself moved a little leaves only its edges; inverted, they read as pen lines on paper.
    edge.ctx.save();
    edge.ctx.globalCompositeOperation = 'copy';
    edge.ctx.filter = 'grayscale(1)';
    edge.ctx.drawImage(still, 0, 0);
    edge.ctx.globalCompositeOperation = 'difference';
    edge.ctx.drawImage(still, step, step);
    edge.ctx.restore();
    ctx.save();
    ctx.globalAlpha = clamp01(e.a * e.env);
    ctx.filter = 'grayscale(1) brightness(5) invert(1) contrast(1.6)';
    ctx.drawImage(edge.canvas, 0, 0, w, h);
    ctx.restore();
  },
  halftone: (e) => {
    const { ctx, w, h } = e;
    filtered(e, 'saturate(1.6) contrast(1.3)', e.a * e.env);
    const gap = e.u / 54;
    ctx.save();
    ctx.globalAlpha = clamp01(0.75 * e.a * e.env);
    ctx.globalCompositeOperation = 'multiply';
    ctx.fillStyle = '#1b1430';
    ctx.beginPath();
    for (let row = 0, y = 0; y < h + gap; y += gap * 0.87, row += 1) {
      for (let x = row % 2 ? gap / 2 : 0; x < w + gap; x += gap) {
        // Bigger dots toward the corners, like ink pooling at the edge of a page.
        const d = Math.hypot(x / w - 0.5, y / h - 0.5);
        const r = gap * (0.1 + d * 0.5);
        ctx.moveTo(x + r, y);
        ctx.arc(x, y, r, 0, TAU);
      }
    }
    ctx.fill();
    ctx.restore();
  },

  old_film: (e) => {
    const { ctx, w, h } = e;
    filtered(e, 'grayscale(0.85) sepia(0.55) contrast(1.12)', Math.min(1, e.env * 1.3));
    // A gentle flicker, far under what counts as a flash.
    fill(e, '#000', (0.05 + noise(Math.floor(e.t * 12)) * 0.09) * e.env);
    speckle(e, 0.1 * e.env);
    ctx.save();
    ctx.globalAlpha = 0.6 * e.env;
    ctx.strokeStyle = '#efe6d2';
    ctx.lineWidth = Math.max(1, e.u * 0.0016);
    for (let i = 0; i < 3; i += 1) {
      const s = Math.floor(e.t * 7) * 9 + i;
      if (noise(s) < 0.45) continue;
      const x = noise(s + 100) * w;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + (noise(s + 3) - 0.5) * w * 0.02, h);
      ctx.stroke();
    }
    ctx.fillStyle = '#17120c';
    for (let i = 0; i < 10; i += 1) {
      const s = Math.floor(e.t * 10) * 21 + i;
      ctx.beginPath();
      ctx.arc(noise(s) * w, noise(s + 1) * h, e.u * 0.003 * (0.4 + noise(s + 2) * 1.6), 0, TAU);
      ctx.fill();
    }
    ctx.restore();
    fill(e, around(e, 0.42, 1, 'rgba(12,8,3,1)'), 0.8 * e.env);
  },
  instant_photo: (e) => {
    const still = e.copy();
    const { ctx, w, h, u } = e;
    const k = out3(Math.min(1, e.t / 0.45)) * Math.min(1, (e.seconds - e.t) / 0.25);
    ctx.save();
    ctx.filter = `${e.blur(18 * k + 0.01)} brightness(${(1 - 0.45 * k).toFixed(3)})`;
    ctx.drawImage(still, 0, 0, w, h);
    ctx.filter = 'none';
    const s = mix(1, 0.74, k);
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-0.05 * k * (0.5 + e.a));
    const edge = u * 0.035 * k;
    ctx.shadowColor = 'rgba(0,0,0,.55)';
    ctx.shadowBlur = u * 0.05 * k;
    ctx.fillStyle = '#f7f3ea';
    ctx.fillRect((-w * s) / 2 - edge, (-h * s) / 2 - edge, w * s + edge * 2, h * s + edge * 4);
    ctx.shadowBlur = 0;
    ctx.drawImage(still, (-w * s) / 2, (-h * s) / 2, w * s, h * s);
    ctx.restore();
  },
  burnt_edge: (e) => {
    const { w, h, u } = e;
    fill(e, around(e, 0.4, 0.95, 'rgba(24,10,2,1)'), e.a * 1.4 * e.env);
    softShapes(e, 10, (burns) => {
      burns.globalAlpha = clamp01(e.env);
      burns.fillStyle = '#0d0502';
      for (let i = 0; i < 46; i += 1) {
        const along = noise(i + 60);
        const r = u * (0.03 + noise(i + 160) * 0.07) * (0.6 + e.a * 0.6);
        const side = i % 4;
        burns.beginPath();
        burns.arc(side === 0 ? 0 : side === 1 ? w : along * w, side === 2 ? 0 : side === 3 ? h : along * h, r, 0, TAU);
        burns.fill();
      }
    });
  },

  mirror: (e) => {
    const still = e.copy();
    const { ctx, w, h } = e;
    ctx.save();
    ctx.translate(w, 0);
    ctx.scale(-1, 1);
    ctx.drawImage(still, 0, 0, still.width / 2, still.height, 0, 0, w / 2, h);
    ctx.restore();
  },
  mirror_up: (e) => {
    const still = e.copy();
    const { ctx, w, h } = e;
    ctx.save();
    ctx.translate(0, h);
    ctx.scale(1, -1);
    ctx.drawImage(still, 0, 0, still.width, still.height / 2, 0, 0, w, h / 2);
    ctx.restore();
  },
  twin: (e) => tiles(e, e.w > e.h ? 2 : 1, e.w > e.h ? 1 : 2),
  quad: (e) => tiles(e, 2, 2),
  strips: (e) => {
    const still = e.copy();
    const { ctx, w, h } = e;
    for (let i = 0; i < 3; i += 1) {
      const k = 1 + i * 0.35 * e.a * Math.min(1, e.env * 1.5);
      ctx.save();
      ctx.beginPath();
      ctx.rect(0, (h / 3) * i, w, h / 3);
      ctx.clip();
      ctx.translate(w / 2, h / 2);
      ctx.scale(k, k);
      ctx.drawImage(still, -w / 2, -h / 2, w, h);
      ctx.restore();
      if (i) {
        ctx.fillStyle = INK;
        ctx.fillRect(0, (h / 3) * i - e.u * 0.004, w, e.u * 0.008);
      }
    }
  },
  echo: (e) => {
    const still = e.copy();
    const { ctx, w, h } = e;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    for (let i = 1; i <= 4; i += 1) {
      const show = clamp01(e.env * 4.6 - i * 0.7);
      if (!show) break;
      const k = 1 - i * 0.3 * (0.45 + e.a * 0.4);
      if (k < 0.08) break;
      ctx.globalAlpha = show;
      ctx.drawImage(still, (-w * k) / 2, (-h * k) / 2, w * k, h * k);
      ctx.strokeStyle = 'rgba(8,8,12,.7)';
      ctx.lineWidth = e.u * 0.005;
      ctx.strokeRect((-w * k) / 2, (-h * k) / 2, w * k, h * k);
    }
    ctx.restore();
  },
  shards: (e) => {
    const still = e.copy();
    const { ctx, w, h } = e;
    const off = 1 - backOut(e.p);
    if (Math.abs(off) < 0.002) return;
    ctx.fillStyle = INK;
    ctx.fillRect(0, 0, w, h);
    const n = 5;
    for (let i = 0; i < n; i += 1) {
      const dir = i % 2 ? 1 : -1;
      const y0 = (h / n) * i;
      const slant = h * 0.07;
      ctx.save();
      ctx.translate(dir * off * w * 0.9 * e.a, 0);
      ctx.beginPath();
      ctx.moveTo(0, y0 + (i ? slant : -slant));
      ctx.lineTo(w, y0 - slant);
      ctx.lineTo(w, y0 + h / n + (i === n - 1 ? slant : -slant) + 1);
      ctx.lineTo(0, y0 + h / n + slant + 1);
      ctx.clip();
      ctx.drawImage(still, 0, 0, w, h);
      ctx.restore();
    }
  },
};

/** The middle of the shot repeated in a grid, each tile keeping its own proportions. */
function tiles(e: Env, cols: number, rows: number): void {
  const still = e.copy();
  const { ctx, w, h } = e;
  const tw = w / cols;
  const th = h / rows;
  const k = Math.min(still.width / tw, still.height / th);
  const sw = tw * k;
  const sh = th * k;
  for (let r = 0; r < rows; r += 1) for (let c = 0; c < cols; c += 1) {
    ctx.drawImage(still, (still.width - sw) / 2, (still.height - sh) / 2, sw, sh, c * tw, r * th, tw, th);
  }
  ctx.fillStyle = INK;
  const line = e.u * 0.008;
  for (let c = 1; c < cols; c += 1) ctx.fillRect(c * tw - line / 2, 0, line, h);
  for (let r = 1; r < rows; r += 1) ctx.fillRect(0, r * th - line / 2, w, line);
}

const PAPER_COLORS = ['#ff9075', '#b599ff', '#6fc7b4', '#ffd166', '#f5f4f7', '#7cc4ff'];

/** Drawn over the picture and stickers, under the captions. */
const OVER: Record<string, Draw> = {
  fade_in: (e) => fill(e, '#000', e.a * (1 - inOut(e.p))),
  fade_out: (e) => fill(e, '#000', e.a * inOut(e.p)),
  white_out: (e) => fill(e, '#fff', e.a * (1 - out3(e.p))),
  lightning: (e) => {
    const { ctx, w, h, u } = e;
    const k = (1 - e.p) ** 2;
    fill(e, '#dfe8ff', 0.75 * e.a * k);
    ctx.save();
    ctx.globalAlpha = clamp01(k * 1.6);
    ctx.strokeStyle = '#fff';
    ctx.shadowColor = '#9db9ff';
    ctx.shadowBlur = u * 0.05;
    ctx.lineWidth = u * 0.012;
    ctx.lineJoin = 'round';
    ctx.beginPath();
    let x = w * 0.62;
    ctx.moveTo(x, -10);
    for (let i = 1; i <= 9; i += 1) {
      x += (noise(i + 300) - 0.55) * w * 0.24;
      ctx.lineTo(x, (h * 0.75 * i) / 9);
    }
    ctx.stroke();
    ctx.restore();
  },

  letterbox: (e) => {
    const bar = e.h * (e.h > e.w ? 0.17 : 0.13) * (0.5 + e.a * 0.8) * inOut(Math.min(1, e.env * 1.2));
    e.ctx.fillStyle = '#000';
    e.ctx.fillRect(0, 0, e.w, bar);
    e.ctx.fillRect(0, e.h - bar, e.w, bar + 1);
  },
  film_strip: (e) => {
    const { ctx, w, h, u } = e;
    const side = u * 0.085;
    const hole = side * 0.52;
    const step = hole * 1.7;
    const roll = (e.t * u * 0.22) % step;
    ctx.save();
    ctx.globalAlpha = Math.min(1, e.env * 1.5);
    ctx.fillStyle = '#0a0908';
    ctx.fillRect(0, 0, side, h);
    ctx.fillRect(w - side, 0, side, h);
    ctx.fillStyle = '#efe8da';
    for (let y = -step + roll; y < h; y += step) {
      for (const x of [side * 0.24, w - side * 0.76]) {
        box(ctx, x, y, hole, hole * 0.8, hole * 0.18);
        ctx.fill();
      }
    }
    ctx.restore();
  },
  viewfinder: (e) => {
    const { ctx, w, h, u } = e;
    const m = u * 0.07;
    const len = u * 0.1;
    ctx.save();
    ctx.globalAlpha = Math.min(1, e.env * 1.5) * (0.5 + e.a * 0.5);
    ctx.strokeStyle = PAPER;
    ctx.lineWidth = u * 0.007;
    ctx.shadowColor = 'rgba(0,0,0,.6)';
    ctx.shadowBlur = u * 0.012;
    ctx.beginPath();
    for (const [x, y, sx, sy] of [[m, m, 1, 1], [w - m, m, -1, 1], [m, h - m, 1, -1], [w - m, h - m, -1, -1]]) {
      ctx.moveTo(x + sx * len, y);
      ctx.lineTo(x, y);
      ctx.lineTo(x, y + sy * len);
    }
    ctx.moveTo(w / 2 - u * 0.03, h / 2);
    ctx.lineTo(w / 2 + u * 0.03, h / 2);
    ctx.moveTo(w / 2, h / 2 - u * 0.03);
    ctx.lineTo(w / 2, h / 2 + u * 0.03);
    ctx.stroke();
    ctx.font = `700 ${u * 0.042}px ${FX_FONT}`;
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ff4d4d';
    // Once a second, and small, so it is a lamp and not a flash.
    if (e.t % 1 < 0.6) {
      ctx.beginPath();
      ctx.arc(m * 1.7, m * 1.75, u * 0.014, 0, TAU);
      ctx.fill();
    }
    ctx.fillStyle = PAPER;
    ctx.textAlign = 'left';
    ctx.fillText(`0:${String(Math.floor(e.t)).padStart(2, '0')}.${Math.floor((e.t % 1) * 10)}`, m * 2.15, m * 1.77);
    ctx.restore();
  },
  shutter: (e) => {
    const { ctx, w, h } = e;
    const close = Math.sin(Math.PI * e.p);
    const r = Math.hypot(w, h) * 0.52 * (1 - close * 0.99);
    ctx.save();
    ctx.fillStyle = '#08080a';
    ctx.beginPath();
    ctx.rect(0, 0, w, h);
    for (let i = 6; i >= 0; i -= 1) {
      const angle = (i / 6) * TAU + close * 0.9;
      if (i === 6) ctx.moveTo(w / 2 + Math.cos(angle) * r, h / 2 + Math.sin(angle) * r);
      else ctx.lineTo(w / 2 + Math.cos(angle) * r, h / 2 + Math.sin(angle) * r);
    }
    ctx.fill('evenodd');
    ctx.restore();
  },

  confetti: (e) => pieces(e, Math.round(50 + 90 * e.a), 1, 0.75, (c, s, i, turn) => {
    c.rotate(turn);
    c.scale(1, Math.cos(turn * 1.7));
    c.fillStyle = PAPER_COLORS[i % PAPER_COLORS.length];
    c.fillRect(-s * 0.7, -s * 0.4, s * 1.4, s * 0.8);
  }),
  snow: (e) => pieces(e, Math.round(50 + 80 * e.a), 1, 0.2, (c, s, i) => {
    c.globalAlpha *= 0.55 + noise(i) * 0.4;
    c.fillStyle = '#fff';
    c.beginPath();
    c.arc(0, 0, s * 0.4, 0, TAU);
    c.fill();
  }),
  rain: (e) => {
    const { ctx } = e;
    fill(e, '#0c1a30', 0.28 * e.a * e.env);
    pieces(e, Math.round(80 + 120 * e.a), 1, 2.6, (c, s) => {
      c.strokeStyle = 'rgba(214,230,255,.55)';
      c.lineWidth = s * 0.09;
      c.beginPath();
      c.moveTo(0, 0);
      c.lineTo(-s * 0.7, s * 4.4);
      c.stroke();
    }, 0);
    ctx.globalAlpha = 1;
  },
  embers: (e) => pieces(e, Math.round(30 + 60 * e.a), -1, 0.4, (c, s, i, turn) => {
    c.globalAlpha *= 0.55 + 0.45 * Math.sin(turn * 3);
    c.globalCompositeOperation = 'lighter';
    c.fillStyle = i % 3 ? '#ff8a2b' : '#ffd27a';
    c.shadowColor = '#ff6a00';
    c.shadowBlur = s;
    c.beginPath();
    c.arc(0, 0, s * 0.26, 0, TAU);
    c.fill();
  }),
  bubbles: (e) => pieces(e, Math.round(14 + 26 * e.a), -1, 0.25, (c, s) => {
    const r = s * 1.5;
    c.strokeStyle = 'rgba(255,255,255,.75)';
    c.lineWidth = r * 0.07;
    c.fillStyle = 'rgba(190,225,255,.12)';
    c.beginPath();
    c.arc(0, 0, r, 0, TAU);
    c.fill();
    c.stroke();
    c.beginPath();
    c.arc(-r * 0.35, -r * 0.35, r * 0.18, 0, TAU);
    c.fillStyle = 'rgba(255,255,255,.8)';
    c.fill();
  }),
  petals: (e) => pieces(e, Math.round(24 + 36 * e.a), 1, 0.25, (c, s, i, turn) => {
    c.rotate(turn);
    c.scale(1, 0.55 + 0.45 * Math.abs(Math.cos(turn)));
    c.fillStyle = i % 3 ? '#ffb3cb' : '#ff8fb3';
    c.beginPath();
    c.ellipse(0, 0, s, s * 0.55, 0, 0, TAU);
    c.fill();
  }, 0.07),
  hearts: (e) => pieces(e, Math.round(12 + 22 * e.a), -1, 0.42, (c, s, i, turn) => {
    c.rotate(Math.sin(turn) * 0.25);
    c.fillStyle = ['#ff5c7a', '#ff8fa6', '#ff3d68'][i % 3];
    heart(c, s * 1.3);
    c.fill();
  }),
  sparkle: (e) => {
    const { ctx, w, h, u } = e;
    ctx.save();
    ctx.fillStyle = '#fffbe8';
    ctx.shadowColor = '#ffe9a0';
    ctx.shadowBlur = u * 0.02;
    for (let i = 0; i < 10 + 18 * e.a; i += 1) {
      const life = (e.t * (0.9 + noise(i + 7) * 0.5) + noise(i + 70)) % 1;
      const s = u * 0.045 * (0.4 + noise(i + 9) * 0.8) * Math.sin(Math.PI * life) * Math.min(1, e.env * 2);
      if (s < 0.5) continue;
      ctx.beginPath();
      star(ctx, noise(i * 3 + 200) * w, noise(i * 3 + 201) * h, 4, s, s * 0.16);
      ctx.fill();
    }
    ctx.restore();
  },
  speed_lines: (e) => {
    const { ctx, w, h } = e;
    const far = Math.hypot(w, h) * 0.6;
    const seed = Math.floor(e.t * 15) * 71;
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.fillStyle = '#fff';
    ctx.globalAlpha = Math.min(1, e.env * 1.6) * 0.9;
    ctx.beginPath();
    for (let i = 0; i < 40 + 50 * e.a; i += 1) {
      const angle = noise(seed + i * 2) * TAU;
      const from = far * (0.5 + noise(seed + i * 2 + 1) * 0.25);
      const half = 0.004 + noise(seed + i) * 0.011;
      ctx.moveTo(Math.cos(angle) * from, Math.sin(angle) * from);
      ctx.lineTo(Math.cos(angle - half) * far, Math.sin(angle - half) * far);
      ctx.lineTo(Math.cos(angle + half) * far, Math.sin(angle + half) * far);
      ctx.closePath();
    }
    ctx.fill();
    ctx.restore();
  },
  shockwave: (e) => {
    const { ctx, w, h, u } = e;
    const r = Math.hypot(w, h) * 0.56 * out3(e.p);
    ctx.save();
    for (const [off, width, al] of [[1, 0.05, 0.9], [0.82, 0.02, 0.55]]) {
      ctx.globalAlpha = clamp01((1 - e.p) * al * (0.5 + e.a));
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = u * width * (1 - e.p * 0.7);
      ctx.beginPath();
      ctx.arc(w / 2, h / 2, r * off, 0, TAU);
      ctx.stroke();
    }
    ctx.restore();
  },
  target: (e) => {
    const { ctx, w, h, u } = e;
    const lock = out3(Math.min(1, e.p / 0.45));
    const r = u * mix(0.42, 0.2, lock);
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate((1 - lock) * 0.8);
    ctx.globalAlpha = Math.min(1, e.env * 2) * (0.4 + e.a * 0.6);
    ctx.strokeStyle = e.color;
    ctx.lineWidth = u * 0.012;
    ctx.shadowColor = 'rgba(0,0,0,.65)';
    ctx.shadowBlur = u * 0.02;
    const leg = r * 0.42;
    ctx.beginPath();
    for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
      ctx.moveTo(sx * r, sy * (r - leg));
      ctx.lineTo(sx * r, sy * r);
      ctx.lineTo(sx * (r - leg), sy * r);
    }
    ctx.stroke();
    if (lock > 0.98) {
      ctx.beginPath();
      ctx.arc(0, 0, u * 0.012, 0, TAU);
      ctx.fillStyle = e.color;
      ctx.fill();
    }
    ctx.restore();
  },
  circle_it: (e) => {
    const { ctx, w, h, u } = e;
    const go = inOut(Math.min(1, e.t / 0.55));
    ctx.save();
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-0.12);
    ctx.globalAlpha = clamp01((e.seconds - e.t) / 0.2) * (0.4 + e.a * 0.6);
    ctx.strokeStyle = e.color;
    ctx.lineWidth = u * 0.016;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    const steps = 90;
    for (let i = 0; i <= steps * go; i += 1) {
      const q = i / steps;
      // A little over one turn that drifts outward, as a pen does.
      const angle = -2.2 + q * TAU * 1.12;
      const r = u * (0.235 + q * 0.018 + Math.sin(q * 11) * 0.005);
      const x = Math.cos(angle) * r * 1.12;
      const y = Math.sin(angle) * r * 0.92;
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    }
    ctx.stroke();
    ctx.restore();
  },
  arrow: (e) => {
    const { ctx, w, h, u } = e;
    const s = u * 0.16;
    ctx.save();
    ctx.globalAlpha = Math.min(1, e.env * 2);
    ctx.translate(w / 2 + u * 0.24, h / 2 - u * 0.24);
    ctx.rotate(2.36);
    ctx.translate(-Math.abs(Math.sin(e.t * 5)) * u * 0.05, 0);
    ctx.beginPath();
    ctx.moveTo(s, 0);
    ctx.lineTo(s * 0.25, -s * 0.62);
    ctx.lineTo(s * 0.25, -s * 0.24);
    ctx.lineTo(-s * 0.9, -s * 0.24);
    ctx.lineTo(-s * 0.9, s * 0.24);
    ctx.lineTo(s * 0.25, s * 0.24);
    ctx.lineTo(s * 0.25, s * 0.62);
    ctx.closePath();
    ctx.lineJoin = 'round';
    ctx.lineWidth = u * 0.02;
    ctx.strokeStyle = '#090a0d';
    ctx.stroke();
    ctx.fillStyle = e.color;
    ctx.fill();
    ctx.restore();
  },

  big_title: (e) => {
    const { ctx, w, h, u } = e;
    ctx.globalAlpha = textAlpha(e);
    ctx.textAlign = 'center';
    const f = fit(ctx, e.label, 900, u * 0.16, w * 0.8, 3);
    const k = mix(0.94, 1.03, e.p);
    ctx.translate(w / 2, h * 0.42);
    ctx.scale(k, k);
    words(e, f.lines, f.size, 0, 0, PAPER);
  },
  slam: (e) => {
    const { ctx, w, h, u } = e;
    const hit = clamp01(e.t / 0.16);
    ctx.globalAlpha = Math.min(hit, textAlpha(e) + (e.t < 0.2 ? 1 : 0));
    ctx.textAlign = 'center';
    const f = fit(ctx, e.label.toUpperCase(), 900, u * 0.24, w * 0.82, 2);
    const shake = hit === 1 ? Math.max(0, 1 - (e.t - 0.16) / 0.2) : 0;
    ctx.translate(w / 2 + wander(e.t * 40, 8) * u * 0.02 * shake, h * 0.42 + wander(e.t * 43, 9) * u * 0.02 * shake);
    const k = mix(2.6, 1, out3(hit));
    ctx.scale(k, k);
    words(e, f.lines, f.size, 0, 0, e.color);
  },
  typed: (e) => {
    const { ctx, w, h, u } = e;
    ctx.globalAlpha = clamp01((e.seconds - e.t) / 0.16);
    const f = fit(ctx, e.label, 800, u * 0.09, w * 0.78, 3);
    const all = f.lines.join('').length;
    let left = Math.ceil(all * clamp01(e.p / 0.6));
    const rows = f.lines.map((line) => {
      const part = line.slice(0, Math.max(0, left));
      left -= line.length;
      return part;
    });
    const rtl = ctx.direction === 'rtl';
    ctx.textAlign = rtl ? 'right' : 'left';
    // Each row keeps the place the finished line will have, so nothing slides as letters arrive.
    rows.forEach((row, i) => {
      if (!row) return;
      const x = w / 2 + (ctx.measureText(f.lines[i]).width / 2) * (rtl ? 1 : -1);
      words(e, [row], f.size, x, h * 0.42 + (i - (rows.length - 1) / 2) * f.size * 1.1, PAPER);
    });
  },
  lower_third: (e) => {
    const { ctx, w, h, u } = e;
    const go = out3(Math.min(1, e.t / 0.35)) * clamp01((e.seconds - e.t) / 0.2);
    const f = fit(ctx, e.label, 800, u * 0.066, w * 0.62, 1);
    const tw = ctx.measureText(f.lines[0] ?? '').width;
    const pad = f.size * 0.55;
    const bh = f.size * 1.75;
    const x = w * 0.08;
    // Above the band the phone apps cover, on a tall frame.
    const y = h * (h > w ? 0.68 : 0.8);
    ctx.globalAlpha = clamp01(go * 2);
    ctx.fillStyle = e.color;
    ctx.fillRect(x, y, u * 0.014, bh);
    ctx.beginPath();
    ctx.rect(x + u * 0.014, y, (tw + pad * 2) * go, bh);
    ctx.clip();
    ctx.fillStyle = 'rgba(10,11,14,.88)';
    ctx.fillRect(x + u * 0.014, y, tw + pad * 2, bh);
    ctx.fillStyle = PAPER;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillText(f.lines[0] ?? '', x + u * 0.014 + pad, y + bh / 2);
  },
  chapter: (e) => {
    e.ctx.globalAlpha = textAlpha(e);
    card(e, e.label, { size: e.u * 0.062, width: e.w * 0.7, rows: 2, x: e.w / 2, y: e.h * 0.2, bg: PAPER, ink: INK });
  },
  tag: (e) => {
    const { ctx, w, h, u } = e;
    const k = backOut(Math.min(1, e.t / 0.28));
    ctx.globalAlpha = textAlpha(e);
    ctx.translate(w / 2, h * 0.3);
    ctx.rotate(-0.09);
    ctx.scale(k, k);
    card(e, e.label, { size: u * 0.082, width: w * 0.72, rows: 2, x: 0, y: 0, bg: e.color, ink: inkFor(e.color), weight: 900 });
  },
  ticker: (e) => {
    const { ctx, w, h, u } = e;
    const size = u * 0.05;
    const y = h * (h > w ? 0.74 : 0.86);
    ctx.globalAlpha = textAlpha(e);
    ctx.fillStyle = 'rgba(10,11,14,.9)';
    ctx.fillRect(0, y - size, w, size * 2);
    ctx.fillStyle = e.color;
    ctx.fillRect(0, y - size, w, u * 0.006);
    ctx.font = `700 ${size}px ${FX_FONT}`;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = PAPER;
    const text = `${e.label}   •   `;
    const tw = Math.max(1, ctx.measureText(text).width);
    // It runs so the start of the words comes in first.
    const gone = (e.t * u * 0.22) % tw;
    for (let x = ctx.direction === 'rtl' ? gone - tw : -gone; x < w; x += tw) ctx.fillText(text, x, y + u * 0.003);
  },
  quote: (e) => {
    const { ctx, w, h, u } = e;
    ctx.globalAlpha = textAlpha(e);
    card(e, `“${e.label}”`, { size: u * 0.085, width: w * 0.72, rows: 4, x: w / 2, y: h * 0.42, bg: 'rgba(10,11,14,.86)', ink: PAPER, weight: 700, r: u * 0.03 });
  },
  count_up: (e) => {
    const { ctx, w, h, u } = e;
    // Keeps whatever is typed round the number: $1,200, 40%, 12 wins.
    const found = /[\d,]*\.?\d+/.exec(e.label);
    const goal = Number((found?.[0] ?? '0').replace(/,/g, ''));
    const places = (found?.[0].split('.')[1] ?? '').length;
    const now = (goal * out3(e.p / 0.7)).toFixed(places);
    const shown = found ? e.label.replace(found[0], Number(now).toLocaleString('en-US', { minimumFractionDigits: places })) : e.label;
    ctx.globalAlpha = textAlpha(e);
    ctx.textAlign = 'center';
    // Sized for the finished number, so it doesn't shrink as digits arrive.
    const f = fit(ctx, e.label, 900, u * 0.26, w * 0.8, 1);
    words(e, [shown], f.size, w / 2, h * 0.42, e.color);
  },
  countdown: (e) => {
    const { ctx, w, h, u } = e;
    const from = Math.min(10, Math.max(1, Math.round(Number(e.label) || 3)));
    const step = e.seconds / from;
    const n = from - Math.min(from - 1, Math.floor(e.t / step));
    const q = (e.t % step) / step;
    ctx.globalAlpha = clamp01(Math.min(1, (1 - q) * 4));
    ctx.textAlign = 'center';
    const size = u * 0.42;
    ctx.font = `900 ${size}px ${FX_FONT}`;
    ctx.translate(w / 2, h * 0.42);
    const k = mix(1.35, 1, out3(q * 2.5));
    ctx.save();
    ctx.scale(k, k);
    words(e, [String(n)], size, 0, 0, PAPER);
    ctx.restore();
    ctx.strokeStyle = e.color;
    ctx.lineWidth = u * 0.018;
    ctx.beginPath();
    ctx.arc(0, 0, u * 0.3, -Math.PI / 2, -Math.PI / 2 + TAU * (1 - q));
    ctx.stroke();
  },
  progress: (e) => {
    const { ctx, w, h, u } = e;
    const y = h > w ? h * 0.12 : h * 0.04;
    const bh = u * 0.016;
    ctx.globalAlpha = Math.min(1, e.t / 0.1);
    ctx.fillStyle = 'rgba(10,11,14,.6)';
    box(ctx, w * 0.06, y, w * 0.88, bh, bh);
    ctx.fill();
    ctx.fillStyle = e.color;
    box(ctx, w * 0.06, y, Math.max(bh, w * 0.88 * e.p), bh, bh);
    ctx.fill();
  },
  end_card: (e) => {
    const { ctx, w, h, u } = e;
    const go = out3(Math.min(1, e.t / 0.5));
    fill(e, '#08080a', 0.78 * go);
    ctx.globalAlpha = go;
    ctx.textAlign = 'center';
    const f = fit(ctx, e.label, 900, u * 0.13, w * 0.78, 3);
    words(e, f.lines, f.size, w / 2, h * 0.44 + (1 - go) * u * 0.06, PAPER, false);
    ctx.fillStyle = e.color;
    ctx.fillRect(w / 2 - u * 0.06 * go, h * 0.44 + f.lines.length * f.size * 0.62 + u * 0.03, u * 0.12 * go, u * 0.012);
  },
};

/** Every id something draws, for the test that no listed effect is empty. */
export const DRAWN_FX: readonly string[] = [...Object.keys(PICTURE), ...Object.keys(OVER)];

/* ---------- Shared canvases ---------- */

type Layer = { canvas: Surface; ctx: Ctx };
const shared = new Map<string, Layer>();
let tile: Surface | null | undefined;

function make(w: number, h: number): Layer | null {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(w, h);
    const ctx = canvas.getContext('2d');
    if (ctx) return { canvas, ctx };
  }
  if (typeof document === 'undefined') return null;
  const canvas = Object.assign(document.createElement('canvas'), { width: w, height: h });
  const ctx = canvas.getContext('2d');
  return ctx ? { canvas, ctx } : null;
}

/** A cleared canvas kept between frames. Each is used and finished with inside one draw, so callers can share. */
export function scratch(name: string, w: number, h: number): Layer | null {
  let layer = shared.get(name) ?? null;
  if (!layer) {
    layer = make(w, h);
    if (!layer) return null;
    shared.set(name, layer);
  } else if (layer.canvas.width !== w || layer.canvas.height !== h) {
    layer.canvas.width = w;
    layer.canvas.height = h;
  } else layer.ctx.clearRect(0, 0, w, h);
  return layer;
}

function noiseTile(): Surface | null {
  if (tile !== undefined) return tile;
  const layer = make(220, 220);
  if (layer) {
    const image = layer.ctx.createImageData(220, 220);
    for (let i = 0; i < image.data.length; i += 4) {
      const v = noise(i + 9000) * 255;
      image.data.set([v, v, v, 255], i);
    }
    layer.ctx.putImageData(image, 0, 0);
  }
  tile = layer?.canvas ?? null;
  return tile;
}

type Placed = { type: string; fx?: string; start: number; duration: number; intensity: number; label?: string };

/**
 * Draws every library effect playing at `time`. 'picture' ones change the picture and run before text and
 * stickers; 'over' ones go on top of it. The canvas may be any size: the transform says how it maps to w × h.
 * A 'picture' one that lasts the whole video (`total` seconds) is there from the first frame to the last.
 */
export function drawFx(
  ctx: Ctx, w: number, h: number, effects: readonly Placed[], time: number, fps: number,
  stage: 'picture' | 'over', highlight: string, filterScale = 1, total = Infinity,
): void {
  const table = stage === 'picture' ? PICTURE : OVER;
  for (const item of effects) {
    if (item.type !== 'fx' || !item.fx) continue;
    const draw = table[item.fx];
    const whole = stage === 'picture' && item.start < 0.05 && item.start + item.duration > total - 0.05;
    const t = whole ? Math.min(Math.max(0, time - item.start), item.duration) : time - item.start;
    if (!draw || t < 0 || t > item.duration || item.duration < 0.02) continue;
    const ramp = Math.min(0.35, item.duration / 3);
    const label = (item.label ?? fxSpec(item.fx)?.label ?? '').trim() || ' ';
    ctx.save();
    ctx.filter = 'none';
    ctx.direction = flowOf(label);
    draw({
      ctx, w, h, u: Math.min(w, h), t,
      p: clamp01(t / item.duration),
      seconds: item.duration,
      a: clamp01(item.intensity),
      env: whole ? 1 : clamp01(Math.min(1, t / ramp, (item.duration - t) / ramp)),
      frame: Math.floor(time * fps + 1e-6),
      label,
      color: highlightOf(highlight),
      copy: () => {
        const layer = scratch('copy', ctx.canvas.width, ctx.canvas.height);
        layer?.ctx.drawImage(ctx.canvas, 0, 0);
        return layer?.canvas ?? ctx.canvas;
      },
      blur: (px) => `blur(${(px * filterScale * (Math.min(w, h) / 1080)).toFixed(2)}px)`,
    });
    ctx.restore();
  }
}
