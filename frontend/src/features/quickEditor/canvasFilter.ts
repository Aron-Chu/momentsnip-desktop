/**
 * Safari has no `ctx.filter`, on a Mac or an iPhone, and leaves out every blur and color look without
 * an error. This gives its canvas one, so the drawing code stays the same everywhere. A browser with
 * its own is left alone.
 *
 * Only drawImage goes through it: shapes that need a filter are drawn on a spare canvas first.
 */
type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
/** A 3 × 4 color matrix, row by row: red, green, blue, then what to add. */
export type Matrix = readonly number[];
export type Step = { kind: 'color'; matrices: Matrix[] } | { kind: 'blur'; sigma: number };

const LUMA = [0.2126, 0.7152, 0.0722] as const;
const diagonal = (k: number, add = 0): Matrix => [k, 0, 0, add, 0, k, 0, add, 0, 0, k, add];
/** The picture mixed with a fixed matrix: 0 leaves it alone. */
const towards = (m: Matrix, amount: number): Matrix => diagonal(1).map((v, i) => v + (m[i] - v) * amount);
const GRAY: Matrix = [...LUMA, 0, ...LUMA, 0, ...LUMA, 0];
const SEPIA: Matrix = [0.393, 0.769, 0.189, 0, 0.349, 0.686, 0.168, 0, 0.272, 0.534, 0.131, 0];

function hueRotate(degrees: number): Matrix {
  const c = Math.cos((degrees * Math.PI) / 180);
  const s = Math.sin((degrees * Math.PI) / 180);
  return [
    0.213 + c * 0.787 - s * 0.213, 0.715 - c * 0.715 - s * 0.715, 0.072 - c * 0.072 + s * 0.928, 0,
    0.213 - c * 0.213 + s * 0.143, 0.715 + c * 0.285 + s * 0.14, 0.072 - c * 0.072 - s * 0.283, 0,
    0.213 - c * 0.213 - s * 0.787, 0.715 - c * 0.715 + s * 0.715, 0.072 + c * 0.928 + s * 0.072, 0,
  ];
}

/** The matrices the CSS filter functions are defined by. */
const COLOR: Record<string, (v: number) => Matrix> = {
  brightness: (v) => diagonal(v),
  contrast: (v) => diagonal(v, 0.5 - 0.5 * v),
  invert: (v) => diagonal(1 - 2 * Math.min(1, v), Math.min(1, v)),
  saturate: (v) => towards(GRAY, 1 - v),
  grayscale: (v) => towards(GRAY, Math.min(1, v)),
  sepia: (v) => towards(SEPIA, Math.min(1, v)),
  'hue-rotate': hueRotate,
};

/** What a filter string asks for, in order, or null when it holds something this can't draw. */
export function filterSteps(filter: string): Step[] | null {
  const text = filter.trim();
  if (!text || text === 'none') return [];
  const steps: Step[] = [];
  const left = text.replace(/([a-z-]+)\(\s*(-?[\d.]+)(px|deg)?\s*\)/g, (whole, name: string, number: string, unit = '') => {
    const value = Number(number);
    if (!Number.isFinite(value) || unit !== (name === 'blur' ? 'px' : name === 'hue-rotate' ? 'deg' : '')) return whole;
    if (name === 'blur') {
      // Under a twentieth of a pixel nothing moves.
      if (value >= 0.05) steps.push({ kind: 'blur', sigma: value });
      return '';
    }
    const matrix = COLOR[name]?.(value);
    if (!matrix) return whole;
    const last = steps[steps.length - 1];
    // More than the shader holds goes in a second pass.
    if (last?.kind === 'color' && last.matrices.length < MAX_MATRICES) last.matrices.push(matrix);
    else steps.push({ kind: 'color', matrices: [matrix] });
    return '';
  });
  return left.trim() ? null : steps;
}

/** How far a blur spreads, past which there is nothing to see. */
const reach = (sigma: number) => Math.ceil(sigma * 3);

/**
 * A wide blur is done on a smaller copy. Shrinking and growing soften the picture too, so the blur
 * itself is that much weaker.
 */
export function blurPlan(sigma: number): { halvings: number; sigma: number } {
  let halvings = 0;
  while (sigma / 2 ** halvings > 4 && halvings < 5) halvings += 1;
  const f = 2 ** halvings;
  const own = halvings ? (f * f - 1) / 12 + (f * f) / 6 : 0;
  return { halvings, sigma: Math.sqrt(Math.max(0.01, sigma * sigma - own)) / f };
}

/* ---------- WebGL ---------- */

const MAX_MATRICES = 8;
const VERTEX = `#version 300 es
in vec2 at; uniform float flip; out vec2 uv;
void main() { uv = vec2(at.x, mix(at.y, 1.0 - at.y, flip)); gl_Position = vec4(at * 2.0 - 1.0, 0.0, 1.0); }`;
/** Each matrix works on plain color and is cut to what a screen can show before the next one, as browsers do it. */
const COLOR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv; uniform sampler2D picture; uniform int count; uniform mat3 turn[${MAX_MATRICES}]; uniform vec3 add[${MAX_MATRICES}]; out vec4 color;
void main() {
  color = texture(picture, uv);
  if (count == 0 || color.a == 0.0) return;
  vec3 c = color.rgb / color.a;
  for (int i = 0; i < count; i++) c = clamp(turn[i] * c + add[i], 0.0, 1.0);
  color.rgb = c * color.a;
}`;
const BLUR_FRAGMENT = `#version 300 es
precision highp float;
in vec2 uv; uniform sampler2D picture; uniform vec2 by; uniform float sigma; out vec4 color;
void main() {
  int far = int(ceil(sigma * 3.0));
  vec4 sum = texture(picture, uv);
  float whole = 1.0;
  for (int i = 1; i <= far; i++) {
    float w = exp(-float(i * i) / (2.0 * sigma * sigma));
    sum += w * (texture(picture, uv + by * float(i)) + texture(picture, uv - by * float(i)));
    whole += 2.0 * w;
  }
  color = sum / whole;
}`;

type Picture = { texture: WebGLTexture; frame: WebGLFramebuffer; w: number; h: number };
type Engine = ReturnType<typeof createEngine>;

function createEngine() {
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, depth: false, stencil: false });
  if (!gl) return null;

  const program = (fragment: string) => {
    const made = gl.createProgram();
    for (const [type, code] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, fragment]] as const) {
      const shader = gl.createShader(type);
      if (!shader) return null;
      gl.shaderSource(shader, code);
      gl.compileShader(shader);
      gl.attachShader(made, shader);
    }
    gl.bindAttribLocation(made, 0, 'at');
    gl.linkProgram(made);
    if (!gl.getProgramParameter(made, gl.LINK_STATUS)) return null;
    const names = new Map<string, WebGLUniformLocation | null>();
    return { made, at: (name: string) => names.get(name) ?? (names.set(name, gl.getUniformLocation(made, name)), names.get(name)!) };
  };
  const color = program(COLOR_FRAGMENT);
  const blur = program(BLUR_FRAGMENT);
  if (!color || !blur) return null;

  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 2, 0, 0, 2]), gl.STATIC_DRAW);
  gl.enableVertexAttribArray(0);
  gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
  gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);

  const texture = () => {
    const made = gl.createTexture();
    gl.bindTexture(gl.TEXTURE_2D, made);
    for (const [key, value] of [
      [gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
      [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    ]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    return made;
  };
  const source = texture();
  /** Two of each size, to draw from one into the other. */
  const kept = new Map<string, Picture[]>();
  const target = (w: number, h: number, from: WebGLTexture): Picture => {
    const key = `${w}x${h}`;
    let pair = kept.get(key);
    if (!pair) {
      if (kept.size >= 12) {
        for (const p of [...kept.values()].flat()) {
          if (p.texture !== from) { gl.deleteTexture(p.texture); gl.deleteFramebuffer(p.frame); }
        }
        kept.clear();
      }
      pair = [0, 1].map(() => {
        const made = texture();
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA8, w, h, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
        const frame = gl.createFramebuffer();
        gl.bindFramebuffer(gl.FRAMEBUFFER, frame);
        gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, made, 0);
        return { texture: made, frame, w, h };
      });
      kept.set(key, pair);
    }
    return pair[0].texture === from ? pair[1] : pair[0];
  };

  /** Runs one pass from a texture into another, or onto the canvas, which is the other way up. */
  const pass = (use: NonNullable<ReturnType<typeof program>>, from: WebGLTexture, to: Picture | null, w: number, h: number) => {
    gl.bindFramebuffer(gl.FRAMEBUFFER, to?.frame ?? null);
    gl.viewport(0, 0, w, h);
    gl.bindTexture(gl.TEXTURE_2D, from);
    gl.uniform1f(use.at('flip'), to ? 0 : 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const recolor = (matrices: Matrix[], from: WebGLTexture, to: Picture | null, w: number, h: number) => {
    gl.useProgram(color.made);
    gl.uniform1i(color.at('count'), matrices.length);
    if (matrices.length) {
      // WebGL reads a matrix column by column.
      gl.uniformMatrix3fv(color.at('turn'), false, matrices.flatMap((m) => [m[0], m[4], m[8], m[1], m[5], m[9], m[2], m[6], m[10]]));
      gl.uniform3fv(color.at('add'), matrices.flatMap((m) => [m[3], m[7], m[11]]));
    }
    pass(color, from, to, w, h);
  };

  return {
    canvas,
    lost: () => gl.isContextLost(),
    /** Draws `picture` through the steps into the bottom left of the canvas. Both sides divide by 32, so a shrunk copy lines up. */
    run(picture: HTMLCanvasElement | OffscreenCanvas, steps: Step[]): boolean {
      const { width: w, height: h } = picture;
      if (canvas.width < w) canvas.width = w;
      if (canvas.height < h) canvas.height = h;
      gl.bindTexture(gl.TEXTURE_2D, source);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, picture as HTMLCanvasElement);
      let from: WebGLTexture = source;
      let end: Matrix[] = [];
      steps.forEach((step, i) => {
        if (step.kind === 'color') {
          if (i === steps.length - 1) { end = step.matrices; return; }
          const to = target(w, h, from);
          recolor(step.matrices, from, to, w, h);
          from = to.texture;
          return;
        }
        const plan = blurPlan(step.sigma);
        let [sw, sh] = [w, h];
        for (let k = 0; k < plan.halvings; k += 1) {
          sw /= 2;
          sh /= 2;
          const to = target(sw, sh, from);
          recolor([], from, to, sw, sh);
          from = to.texture;
        }
        for (const by of [[1 / sw, 0], [0, 1 / sh]]) {
          const to = target(sw, sh, from);
          gl.useProgram(blur.made);
          gl.uniform2f(blur.at('by'), by[0], by[1]);
          gl.uniform1f(blur.at('sigma'), plan.sigma);
          pass(blur, from, to, sw, sh);
          from = to.texture;
        }
      });
      recolor(end, from, null, w, h);
      return !gl.isContextLost();
    },
  };
}

/* ---------- The canvas's own drawImage, with a filter ---------- */

let engine: Engine = null;
let missed = 0;
/** How many pictures were drawn without their filter because the graphics chip let go. A saved video must not hold one. */
export const missedFilters = (): number => missed;

const layers = new Map<string, Ctx>();
/** A cleared spare canvas. Its size goes up in steps, so one that moves a little each frame keeps the same canvas. */
function layerFor(w: number, h: number): Ctx | null {
  const [lw, lh] = [Math.ceil(w / 64) * 64, Math.ceil(h / 64) * 64];
  const key = `${lw}x${lh}`;
  let ctx = layers.get(key) ?? null;
  if (!ctx) {
    if (layers.size >= 6) layers.delete(layers.keys().next().value!);
    ctx = Object.assign(document.createElement('canvas'), { width: lw, height: lh }).getContext('2d');
    if (!ctx) return null;
    layers.set(key, ctx);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, lw, lh);
  return ctx;
}

type Sized = { videoWidth?: number; naturalWidth?: number; displayWidth?: number; width?: unknown; videoHeight?: number; naturalHeight?: number; displayHeight?: number; height?: unknown };
const sizeOf = (s: Sized): [number, number] => [
  s.videoWidth ?? s.naturalWidth ?? s.displayWidth ?? Number(s.width),
  s.videoHeight ?? s.naturalHeight ?? s.displayHeight ?? Number(s.height),
];

/** Where a drawing lands on the canvas, in whole pixels, with room for its blur. Null when none of it shows. */
export function landing(
  m: { a: number; b: number; c: number; d: number; e: number; f: number },
  box: readonly [x: number, y: number, w: number, h: number], room: number, width: number, height: number,
): { x: number; y: number; w: number; h: number } | null {
  const [x, y, w, h] = box;
  const corners = [[x, y], [x + w, y], [x, y + h], [x + w, y + h]];
  const xs = corners.map(([px, py]) => m.a * px + m.c * py + m.e);
  const ys = corners.map(([px, py]) => m.b * px + m.d * py + m.f);
  const left = Math.max(-room, Math.floor(Math.min(...xs)) - room);
  const top = Math.max(-room, Math.floor(Math.min(...ys)) - room);
  const right = Math.min(width + room, Math.ceil(Math.max(...xs)) + room);
  const bottom = Math.min(height + room, Math.ceil(Math.max(...ys)) + room);
  if (!(right > left && bottom > top) || right <= 0 || bottom <= 0 || left >= width || top >= height) return null;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

type Held = { filter: string; saved: string[] };
type DrawImage = (this: Ctx, ...args: unknown[]) => void;

function give(proto: Ctx, held: WeakMap<Ctx, Held>): void {
  const own = proto.drawImage as DrawImage;
  const { save, restore } = proto;
  const of = (ctx: Ctx): Held => {
    let h = held.get(ctx);
    if (!h) held.set(ctx, (h = { filter: 'none', saved: [] }));
    return h;
  };
  Object.defineProperty(proto, 'filter', {
    configurable: true,
    enumerable: true,
    get(this: Ctx) { return of(this).filter; },
    set(this: Ctx, value: string) { of(this).filter = String(value); },
  });
  proto.save = function (this: Ctx) {
    const h = of(this);
    h.saved.push(h.filter);
    save.call(this);
  };
  proto.restore = function (this: Ctx) {
    const h = of(this);
    h.filter = h.saved.pop() ?? h.filter;
    restore.call(this);
  };
  proto.drawImage = function (this: Ctx, ...args: unknown[]) {
    const filter = held.get(this)?.filter ?? 'none';
    if (filter === 'none') return own.apply(this, args);
    const steps = filterSteps(filter);
    if (steps && !steps.length) return own.apply(this, args);
    const image = args[0] as Sized;
    const at = args.slice(args.length === 9 ? 5 : 1) as number[];
    const [w, h] = at.length === 4 ? [at[2], at[3]] : sizeOf(image);
    const room = (steps ?? []).reduce((sum, s) => sum + (s.kind === 'blur' ? reach(s.sigma) : 0), 0);
    const matrix = this.getTransform();
    const spot = landing(matrix, [at[0], at[1], w, h], room, this.canvas.width, this.canvas.height);
    // Off the canvas, and with 'copy' that still clears it.
    if (!spot) return own.apply(this, args);
    const layer = steps && layerFor(spot.w, spot.h);
    if (engine?.lost()) engine = null;
    engine ??= createEngine();
    if (layer) {
      layer.setTransform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e - spot.x, matrix.f - spot.y);
      layer.imageSmoothingEnabled = this.imageSmoothingEnabled;
      layer.imageSmoothingQuality = this.imageSmoothingQuality;
      // Its own drawImage: a spare canvas is on the page, and `this` may not be.
      (layer.drawImage as DrawImage).apply(layer, args);
    }
    if (!layer || !engine?.run(layer.canvas, steps)) {
      missed += 1;
      return own.apply(this, args);
    }
    save.call(this);
    this.setTransform(1, 0, 0, 1, 0, 0);
    const { width, height } = layer.canvas;
    own.call(this, engine.canvas, 0, engine.canvas.height - height, width, height, spot.x, spot.y, width, height);
    restore.call(this);
  };
}

/** Whether this browser draws blurs and color looks, on its own or with the above. */
export const drawsFilters: boolean = (() => {
  if (typeof CanvasRenderingContext2D === 'undefined') return false;
  if ('filter' in CanvasRenderingContext2D.prototype) return true;
  engine = createEngine();
  if (!engine) return false;
  const held = new WeakMap<Ctx, Held>();
  give(CanvasRenderingContext2D.prototype, held);
  if (typeof OffscreenCanvasRenderingContext2D !== 'undefined') give(OffscreenCanvasRenderingContext2D.prototype, held);
  return true;
})();
