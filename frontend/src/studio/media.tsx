import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, ReactNode, RefObject } from 'react';
import { renderCompositeFrame } from '../features/quickEditor/canvasRenderer';
import {
  CAPTION_SAFE_ZONE,
  NEUTRAL_ADJUST, TRANSITION_SECONDS, getOutputDimensions,
  type EditorEffect, type QuickEditorState, type TimelineSegment, type TransitionKind,
} from '../features/quickEditor/model';
import type { PlayheadStore } from '../features/quickEditor/playhead';
import { prefersReducedMotion } from '../features/quickEditor/motion';

type Playing = { videoEl: HTMLVideoElement | null; playhead: PlayheadStore };

/** Calls `paint` a frame after anything that could change the picture, and never twice in one frame. */
export function useRepaint({ videoEl, playhead }: Playing, paint: () => void, on: boolean, watch: readonly unknown[]): void {
  const latest = useRef(paint);
  latest.current = paint;
  useEffect(() => {
    if (!on) return;
    let frame = 0;
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(() => { frame = 0; latest.current(); });
    };
    queue();
    const stop = playhead.subscribe(queue);
    const events = ['seeked', 'loadeddata', 'pause'] as const;
    events.forEach((name) => videoEl?.addEventListener(name, queue));
    return () => {
      stop();
      events.forEach((name) => videoEl?.removeEventListener(name, queue));
      if (frame) cancelAnimationFrame(frame);
    };
    // `watch` is the caller's own list of what else redraws it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [videoEl, playhead, on, ...watch]);
}

/** Shows exactly what the editor's own preview shows: the same pixels, not a second render. */
export function Mirror({ from, state, on = true, label, ...playing }: Playing & {
  from: RefObject<HTMLCanvasElement | null>; state: QuickEditorState; on?: boolean; label: string;
}) {
  const ref = useRef<HTMLCanvasElement>(null);
  useRepaint(playing, () => {
    const a = from.current;
    const b = ref.current;
    if (!a || !b || a.width < 2) return;
    if (b.width !== a.width || b.height !== a.height) { b.width = a.width; b.height = a.height; }
    b.getContext('2d')?.drawImage(a, 0, 0);
  }, on, [state, on]);
  const { width, height } = getOutputDimensions(state.aspect);
  return <canvas ref={ref} role="img" aria-label={label} style={{ aspectRatio: `${width} / ${height}` } as CSSProperties} />;
}

/** The clip itself, blurred behind the glass. A few pixels are plenty, and a few times a second. */
export function Glow({ sourceUrl, still, ...playing }: Playing & { sourceUrl: string | null; still?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const last = useRef(0);
  const { videoEl } = playing;
  useRepaint(playing, () => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx || !videoEl || videoEl.readyState < 2 || videoEl.videoWidth < 2) return;
    const now = performance.now();
    if (!videoEl.paused && (prefersReducedMotion() || now - last.current < 250)) return;
    last.current = now;
    ctx.drawImage(videoEl, 0, 0, 64, 36);
  }, Boolean(sourceUrl), [sourceUrl]);
  useEffect(() => {
    if (sourceUrl) return;
    const wipe = () => ref.current?.getContext('2d')?.clearRect(0, 0, 64, 36);
    if (!still) { wipe(); return; }
    let live = true;
    const img = new Image();
    img.onload = () => { if (live) ref.current?.getContext('2d')?.drawImage(img, 0, 0, 64, 36); };
    img.src = still;
    return () => { live = false; };
  }, [sourceUrl, still]);
  return <canvas ref={ref} className="glow" width={64} height={36} aria-hidden="true" />;
}

/* ---------- Library pictures, drawn on the person's own clip ---------- */

export type DemoFrames = { a: HTMLCanvasElement; b: HTMLCanvasElement; key: number } | null;

/** Two small stills to show effects on: the frame on screen, and a closer, turned one to cut to. */
export function useDemoFrames(videoEl: HTMLVideoElement | null, sourceUrl: string | null): DemoFrames {
  const [frames, setFrames] = useState<DemoFrames>(null);
  // Taken before the page is first drawn where there is a picture already, so nothing opens empty.
  useLayoutEffect(() => {
    setFrames(null);
    if (!videoEl || !sourceUrl) return;
    let key = 0;
    let wait = 0;
    const take = () => {
      // While it plays, the ones there are stay up. The first ones can't wait for it to stop.
      if (videoEl.readyState < 2 || videoEl.videoWidth < 2 || (key && !videoEl.paused)) return;
      const w = 480;
      const h = Math.max(2, Math.round((w * videoEl.videoHeight) / videoEl.videoWidth));
      const make = () => Object.assign(document.createElement('canvas'), { width: w, height: h });
      const a = make();
      const b = make();
      a.getContext('2d')?.drawImage(videoEl, 0, 0, w, h);
      const ctx = b.getContext('2d');
      if (ctx) {
        ctx.translate(w, 0);
        ctx.scale(-1, 1);
        ctx.drawImage(a, w * 0.22, h * 0.18, w * 0.56, h * 0.56, 0, 0, w, h);
      }
      key += 1;
      setFrames({ a, b, key });
    };
    const soon = () => { window.clearTimeout(wait); wait = window.setTimeout(take, 180); };
    take();
    if (!key) soon();
    videoEl.addEventListener('seeked', soon);
    videoEl.addEventListener('loadeddata', soon);
    return () => {
      window.clearTimeout(wait);
      videoEl.removeEventListener('seeked', soon);
      videoEl.removeEventListener('loadeddata', soon);
    };
  }, [videoEl, sourceUrl]);
  return frames;
}

const piece = (id: string, from: number, to: number, transitionIn: TransitionKind | null = null): TimelineSegment =>
  ({ id, sourceStart: from, sourceEnd: to, speed: 1, muted: false, ramp: null, transitionIn });

/** The person's edit with nothing on it but what the tile is showing. */
function bare(state: QuickEditorState, seconds: number): QuickEditorState {
  return {
    ...state,
    aspect: '1:1', sourceDuration: seconds, layoutMode: 'fill_crop', gameRect: { x: 0, y: 0, w: 1, h: 1 }, hudRect: null,
    segments: [piece('tile', 0, seconds)], effects: [], stickers: [], padHits: [], chatBurstAt: null, hookHeadline: '',
    selectedSegmentId: null, captions: { ...state.captions, enabled: false }, adjust: { ...NEUTRAL_ADJUST }, colorLook: 'none',
  };
}

export type Demo =
  | { kind: 'fx'; list: ReadonlyArray<Pick<EditorEffect, 'type' | 'fx' | 'label' | 'intensity'> & { start: number; duration: number }>; seconds: number }
  | { kind: 'cut'; id: TransitionKind }
  /** `zoom` draws the words closer, for a tile that is short and wide. */
  | { kind: 'caption'; id: QuickEditorState['captions']['style']; zoom?: number }
  | { kind: 'look'; id: QuickEditorState['colorLook'] };

/** One full-size canvas for every cut tile; each paint draws both of its frames. */
let cutStage: HTMLCanvasElement | null = null;

function paintDemo(canvas: HTMLCanvasElement, demo: Demo, state: QuickEditorState, frames: NonNullable<DemoFrames>, p: number): void {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const { width, height } = getOutputDimensions('1:1');
  const scale = canvas.width / width;
  const draw = (from: HTMLCanvasElement, edit: QuickEditorState, t: number) => {
    const zoom = (demo.kind === 'caption' && demo.zoom) || 1;
    // Captions sit a little left of the middle, clear of the apps' buttons. Drawn closer, they are put back in the middle.
    const middle = zoom === 1 ? 0.5 : (CAPTION_SAFE_ZONE.leftRatio + CAPTION_SAFE_ZONE.rightRatio) / 2;
    ctx.setTransform(scale * zoom, 0, 0, (canvas.height / height) * zoom, canvas.width * (0.5 - middle * zoom), (canvas.height / 2) * (1 - zoom));
    renderCompositeFrame(ctx, from, from.width, from.height, edit, t, { filterScale: scale });
  };
  if (demo.kind === 'look') {
    draw(frames.a, { ...bare(state, 1), colorLook: demo.id }, 0);
    return;
  }
  if (demo.kind === 'caption') {
    const sample = { id: 'tile', start: 0, end: 1.2, text: 'Nice shot', words: [{ text: 'Nice', start: 0, end: 0.4 }, { text: 'shot', start: 0.4, end: 1.2 }] };
    draw(frames.a, { ...bare(state, 1.2), captions: { ...state.captions, enabled: true, style: demo.id, yRatio: 0.5, fontSize: state.captions.fontSize * 2, lines: [sample] } }, 0.05 + p * 1.1);
    return;
  }
  if (demo.kind === 'cut') {
    const edit = { ...bare(state, 2), segments: [piece('tile-a', 0, 1), piece('tile-b', 1, 2, demo.id)] };
    // The renderer keeps the frame before a cut only on a canvas of the output's own size, so a cut is drawn there and shrunk.
    cutStage ??= document.createElement('canvas');
    if (cutStage.width !== width || cutStage.height !== height) Object.assign(cutStage, { width, height });
    const big = cutStage.getContext('2d');
    if (!big) return;
    renderCompositeFrame(big, frames.a, frames.a.width, frames.a.height, edit, 0.98);
    renderCompositeFrame(big, frames.b, frames.b.width, frames.b.height, edit, 1 + Math.min(0.999, p) * TRANSITION_SECONDS);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(cutStage, 0, 0, canvas.width, canvas.height);
    return;
  }
  const edit = {
    ...bare(state, demo.seconds),
    effects: demo.list.map((e, i): EditorEffect => ({ id: `tile-${i}`, target: 'both', ...e })),
  };
  draw(frames.a, edit, p * demo.seconds * 0.999);
}

const REST = 0.45;
/** Cuts move fastest at the start. Later than this, a whip pan or a glitch is over and its still looks like the plain picture. */
const REST_CUT = 0.15;
/** Far enough in that the second word is lit. */
const REST_CAPTION = 0.7;

/** A square still of one effect, cut, look or caption style, that plays while it is pointed at or focused. */
/**
 * A grid of choices with one Tab stop. The arrow keys move inside it, so what comes after the grid
 * is one Tab away and not eighty.
 */
export function Tiles({ label, className = 'tiles', children }: { label: string; className?: string; children: ReactNode }) {
  const grid = useRef<HTMLDivElement>(null);
  const last = useRef<HTMLElement | null>(null);
  const all = () => Array.from(grid.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') ?? []);
  const hold = (el: HTMLElement | undefined) => all().forEach((b) => { b.tabIndex = b === el ? 0 : -1; });
  // After every change to what's in it: the last one used, then the one picked, then the first.
  useEffect(() => {
    const now = all();
    hold(now.find((b) => b === last.current) ?? now.find((b) => b.getAttribute('aria-pressed') === 'true') ?? now[0]);
  });
  const move = (e: KeyboardEvent) => {
    const now = all();
    const at = now.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0 || e.ctrlKey || e.metaKey || e.altKey) return;
    const across = now.filter((b) => b.offsetTop === now[0].offsetTop).length || 1;
    const to = { ArrowRight: at + 1, ArrowLeft: at - 1, ArrowDown: at + across, ArrowUp: at - across, Home: 0, End: now.length - 1 }[e.key];
    if (to === undefined) return;
    // The editor's own arrow keys step the video, which isn't what they're for in here.
    e.preventDefault();
    e.stopPropagation();
    now[Math.max(0, Math.min(now.length - 1, to))].focus();
  };
  return (
    <div ref={grid} className={className} role="group" aria-label={label} onKeyDown={move} onFocus={(e) => { last.current = e.target; hold(e.target); }}>{children}</div>
  );
}

export const Tile = memo(function Tile({ demo, state, frames, name, note, pressed, disabled, onPick }: {
  demo: Demo; state: QuickEditorState; frames: DemoFrames; name: string; note?: string;
  pressed?: boolean; disabled?: boolean; onPick: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [live, setLive] = useState(false);

  useEffect(() => {
    const el = button.current;
    if (!el || typeof IntersectionObserver === 'undefined') { setNear(true); return; }
    // The last note is the one that holds: a list that jumps sends “out” and “in” together.
    const watch = new IntersectionObserver((seen) => setNear(seen[seen.length - 1].isIntersecting), { rootMargin: '120px' });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);

  // Each one plays once as it comes into view, one after the next, so what it does shows without a pointer.
  const shown = useRef(false);
  useEffect(() => {
    const el = button.current;
    if (!el || !near || !frames || shown.current || demo.kind === 'look' || prefersReducedMotion()) return;
    const place = Array.from(el.parentElement?.children ?? []).indexOf(el) % 12;
    let stop = 0;
    const start = window.setTimeout(() => {
      shown.current = true;
      setLive(true);
      stop = window.setTimeout(() => { if (!el.matches(':hover, :focus')) setLive(false); }, 1100);
    }, 250 + place * 140);
    return () => { clearTimeout(start); clearTimeout(stop); };
  }, [near, frames, demo]);

  useEffect(() => {
    const el = canvas.current;
    if (!el || !near || !frames) return;
    const paint = (p: number) => {
      try { paintDemo(el, demo, state, frames, p); } catch { /* A tile that can't draw keeps its name and still works. */ }
    };
    if (!live || demo.kind === 'look' || prefersReducedMotion()) { paint(demo.kind === 'caption' ? REST_CAPTION : demo.kind === 'cut' ? REST_CUT : REST); return; }
    const long = demo.kind === 'cut' ? 900 : demo.kind === 'caption' ? 1200 : Math.max(700, demo.seconds * 1000);
    const rest = demo.kind === 'cut' ? 350 : 200;
    const from = performance.now();
    let frame = 0;
    const tick = () => {
      paint(Math.min(1, ((performance.now() - from) % (long + rest)) / long));
      frame = requestAnimationFrame(tick);
    };
    tick();
    return () => cancelAnimationFrame(frame);
  }, [near, live, frames, demo, state]);

  return (
    <button
      ref={button} type="button" className="su-tile" aria-pressed={pressed} disabled={disabled} title={note} onClick={onPick}
      onPointerEnter={() => setLive(true)} onPointerLeave={() => setLive(false)}
      onFocus={() => setLive(true)} onBlur={() => setLive(false)}
    >
      <canvas ref={canvas} width={184} height={184} aria-hidden="true" />
      <span>{name}</span>
    </button>
  );
});

/** Tiles only care about the caption colors and the frame rate, so edits don't redraw a whole library. */
export function useTileState(state: QuickEditorState): QuickEditorState {
  const latest = useRef(state);
  latest.current = state;
  return useMemo(() => latest.current, [state.fps, state.sourceDuration]); // eslint-disable-line react-hooks/exhaustive-deps
}
