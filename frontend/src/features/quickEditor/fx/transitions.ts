import type { TransitionKind } from './catalog.js';
import { scratch, star } from './draw.js';

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
type Surface = HTMLCanvasElement | OffscreenCanvas;
type Cut = { ctx: Ctx; w: number; h: number; was: Surface; now: Surface; p: number; e: number; blur: (px: number) => string };

const TAU = Math.PI * 2;
const image = (c: Cut, s: Surface, x = 0, y = 0, k = 1) => c.ctx.drawImage(s, x + (c.w * (1 - k)) / 2, y + (c.h * (1 - k)) / 2, c.w * k, c.h * k);

/** The new shot is already on the canvas: put the old one back, then show the new one inside `shape`. */
function reveal(c: Cut, shape: (ctx: Ctx) => void): void {
  image(c, c.was);
  c.ctx.beginPath();
  shape(c.ctx);
  c.ctx.clip();
  image(c, c.now);
}
/** The new shot stays, with the old one still showing inside `shape`. */
function remain(c: Cut, shape: (ctx: Ctx) => void): void {
  c.ctx.beginPath();
  shape(c.ctx);
  c.ctx.clip();
  image(c, c.was);
}
function push(c: Cut, x: number, y: number): void {
  image(c, c.was, -x * c.w * c.e, -y * c.h * c.e);
  image(c, c.now, x * c.w * (1 - c.e), y * c.h * (1 - c.e));
}
function turned(c: Cut, s: Surface, angle: number, k: number): void {
  c.ctx.save();
  c.ctx.translate(c.w / 2, c.h / 2);
  c.ctx.rotate(angle);
  c.ctx.scale(k, k);
  c.ctx.drawImage(s, -c.w / 2, -c.h / 2, c.w, c.h);
  c.ctx.restore();
}
const far = (c: Cut) => Math.hypot(c.w, c.h) / 2;

const DRAW: Partial<Record<TransitionKind, (c: Cut) => void>> = {
  dip_black: (c) => {
    if (c.p < 0.5) image(c, c.was);
    c.ctx.globalAlpha = 1 - Math.abs(c.p * 2 - 1);
    c.ctx.fillStyle = '#000';
    c.ctx.fillRect(0, 0, c.w, c.h);
  },
  blur_through: (c) => {
    const s = c.p < 0.5 ? c.was : c.now;
    image(c, s);
    c.ctx.filter = c.blur(40 * (1 - Math.abs(c.p * 2 - 1)) + 0.01);
    image(c, s);
  },
  pixel_through: (c) => {
    const s = c.p < 0.5 ? c.was : c.now;
    const block = Math.max(1, Math.min(c.w, c.h) * 0.09 * (1 - Math.abs(c.p * 2 - 1)));
    const small = scratch('cut', Math.max(1, Math.round(c.w / block)), Math.max(1, Math.round(c.h / block)));
    if (!small) return;
    small.ctx.drawImage(s, 0, 0, small.canvas.width, small.canvas.height);
    c.ctx.imageSmoothingEnabled = false;
    c.ctx.drawImage(small.canvas, 0, 0, c.w, c.h);
  },
  push_left: (c) => push(c, 1, 0),
  push_right: (c) => push(c, -1, 0),
  push_up: (c) => push(c, 0, 1),
  push_down: (c) => push(c, 0, -1),
  slide_over: (c) => {
    image(c, c.was, -c.w * 0.25 * c.e);
    c.ctx.shadowColor = 'rgba(0,0,0,.6)';
    c.ctx.shadowBlur = c.w * 0.05;
    image(c, c.now, c.w * (1 - c.e));
  },
  drop_in: (c) => {
    image(c, c.was);
    c.ctx.shadowColor = 'rgba(0,0,0,.6)';
    c.ctx.shadowBlur = c.w * 0.05;
    image(c, c.now, 0, -c.h * (1 - c.e));
  },
  peel_away: (c) => {
    c.ctx.shadowColor = 'rgba(0,0,0,.6)';
    c.ctx.shadowBlur = c.w * 0.05;
    image(c, c.was, 0, -c.h * c.e);
  },
  wipe_left: (c) => remain(c, (x) => x.rect(0, 0, c.w * (1 - c.e), c.h)),
  wipe_right: (c) => remain(c, (x) => x.rect(c.w * c.e, 0, c.w, c.h)),
  wipe_up: (c) => remain(c, (x) => x.rect(0, 0, c.w, c.h * (1 - c.e))),
  wipe_down: (c) => remain(c, (x) => x.rect(0, c.h * c.e, c.w, c.h)),
  wipe_slant: (c) => remain(c, (x) => {
    const lean = c.h * 0.35;
    const at = -lean + (c.w + lean * 2) * c.e;
    x.moveTo(at + lean, 0);
    x.lineTo(c.w + lean * 2, 0);
    x.lineTo(c.w + lean * 2, c.h);
    x.lineTo(at - lean, c.h);
    x.closePath();
  }),
  clock: (c) => reveal(c, (x) => {
    x.moveTo(c.w / 2, c.h / 2);
    x.arc(c.w / 2, c.h / 2, far(c) * 1.05, -Math.PI / 2, -Math.PI / 2 + TAU * c.p);
    x.closePath();
  }),
  blinds: (c) => reveal(c, (x) => {
    for (let i = 0; i < 8; i += 1) x.rect(0, (c.h / 8) * i, c.w, (c.h / 8) * c.e + 0.5);
  }),
  bars: (c) => reveal(c, (x) => {
    for (let i = 0; i < 6; i += 1) x.rect((c.w / 6) * i, 0, c.w / 6 + 0.5, c.h * Math.min(1, Math.max(0, c.p * 1.8 - i * 0.16)));
  }),
  checker: (c) => reveal(c, (x) => {
    const s = c.w / 6;
    for (let r = 0; r * s < c.h; r += 1) for (let i = 0; i < 6; i += 1) {
      const q = Math.min(1, Math.max(0, c.p * 2 - ((r + i) % 2)));
      if (q > 0) x.rect(i * s, r * s, s * q + 0.5, s + 0.5);
    }
  }),
  iris_open: (c) => reveal(c, (x) => x.arc(c.w / 2, c.h / 2, far(c) * c.e, 0, TAU)),
  iris_close: (c) => remain(c, (x) => x.arc(c.w / 2, c.h / 2, far(c) * (1 - c.e), 0, TAU)),
  diamond: (c) => reveal(c, (x) => star(x, c.w / 2, c.h / 2, 2, (c.w + c.h) * 0.51 * c.e, (c.w + c.h) * 0.51 * c.e)),
  star: (c) => reveal(c, (x) => star(x, c.w / 2, c.h / 2, 5, far(c) * 2.7 * c.p, far(c) * 1.2 * c.p)),
  doors: (c) => {
    for (const side of [0, 1]) {
      const sw = c.was.width / 2;
      c.ctx.drawImage(c.was, side * sw, 0, sw, c.was.height, side * (c.w / 2) + (side ? 1 : -1) * (c.w / 2) * c.e, 0, c.w / 2, c.h);
    }
  },
  zoom_out: (c) => {
    c.ctx.globalAlpha = 1 - c.e;
    image(c, c.was, 0, 0, 1 - 0.35 * c.e);
  },
  zoom_through: (c) => {
    image(c, c.now, 0, 0, 1.5 - 0.5 * c.e);
    c.ctx.globalAlpha = Math.max(0, 1 - c.p * 1.7);
    image(c, c.was, 0, 0, 1 + 1.4 * c.p);
  },
  spin: (c) => {
    // Turned past the corners, so no edge shows at any angle.
    const cover = Math.hypot(c.w, c.h) / Math.min(c.w, c.h);
    const lift = Math.sin(Math.PI * c.p);
    if (c.p < 0.5) turned(c, c.was, c.p * 1.6, 1 + (cover - 1) * lift);
    else turned(c, c.now, (c.p - 1) * 1.6, 1 + (cover - 1) * lift);
  },
  squeeze: (c) => {
    c.ctx.drawImage(c.was, 0, 0, c.w * (1 - c.e), c.h);
    c.ctx.drawImage(c.now, c.w * (1 - c.e), 0, c.w * c.e, c.h);
  },
  light_burn: (c) => {
    c.ctx.save();
    c.ctx.globalAlpha = 1 - c.p;
    image(c, c.was);
    c.ctx.restore();
    const k = Math.sin(Math.PI * c.p);
    const g = c.ctx.createRadialGradient(c.w * c.p, c.h * 0.3, 0, c.w * c.p, c.h * 0.3, far(c) * 1.4);
    g.addColorStop(0, '#ffcf7a');
    g.addColorStop(0.45, 'rgba(255,106,30,.7)');
    g.addColorStop(1, 'rgba(120,10,0,0)');
    c.ctx.globalCompositeOperation = 'screen';
    // Under a third of full brightness across the frame, so a warm wash and not a flash.
    c.ctx.globalAlpha = 0.6 * k;
    c.ctx.fillStyle = g;
    c.ctx.fillRect(0, 0, c.w, c.h);
  },
};

export const HELD_TRANSITIONS: readonly string[] = ['dissolve', ...Object.keys(DRAW)];
/** Whether this one needs the last picture of the shot before it. Without that it plays as a plain cut. */
export const needsHold = (kind: TransitionKind | null | undefined): boolean => !!kind && (kind === 'dissolve' || kind in DRAW);

/** Draws one frame of a transition from `was` to the picture already on `ctx`. False when it isn't one of these. */
export function drawTransition(ctx: Ctx, kind: TransitionKind, was: Surface, w: number, h: number, p: number, filterScale = 1): boolean {
  const e = 1 - (1 - p) ** 3;
  if (kind === 'dissolve') {
    ctx.save();
    ctx.globalAlpha = 1 - e;
    ctx.drawImage(was, 0, 0, w, h);
    ctx.restore();
    return true;
  }
  const draw = DRAW[kind];
  if (!draw) return false;
  const layer = scratch('now', ctx.canvas.width, ctx.canvas.height);
  if (!layer) return false;
  layer.ctx.drawImage(ctx.canvas, 0, 0);
  ctx.save();
  ctx.filter = 'none';
  draw({ ctx, w, h, was, now: layer.canvas, p, e, blur: (px) => `blur(${(px * filterScale * (Math.min(w, h) / 1080)).toFixed(2)}px)` });
  ctx.restore();
  return true;
}
