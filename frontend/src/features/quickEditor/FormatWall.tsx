import { memo, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { renderCompositeFrame } from './canvasRenderer';
import { FORMATS, applyFormat, cardNeed, formatOfState } from './formats';
import type { FormatId, WallState } from './formats';
import { getOutputDimensions } from './model';
import type { QuickEditorState } from './model';
import type { PlayheadStore } from './playhead';

/** Card previews redraw at most this often while the clip plays. */
const PLAYING_REDRAW_MS = 250;
/** Card canvases are this share of the output picture, before the pixel ratio. */
const CARD_SCALE = 0.1;

/** Long enough for the last card's deal-in to finish. */
const DEAL_MS = 800;

/** The clip whose cards have dealt in, so a remount (Pro and back) does not deal them again. */
let dealtSrc: string | null = null;

type Props = {
  state: QuickEditorState;
  wall: WallState;
  videoEl: HTMLVideoElement | null;
  /** Sticker images by id, so cards show stickers as the export does. */
  stickersMap?: Map<string, HTMLImageElement>;
  /** Changes as sticker images load: the map itself changes in place. */
  stickerLoads?: number;
  playhead: PlayheadStore;
  /** Picks a card: the picked card is the clip Make makes. */
  onFocus: (id: FormatId) => void;
  sourceAspect: number;
  disabled?: boolean;
  /** Only these cards, in this order, for a screen that shows them in groups. */
  only?: readonly FormatId[];
  /** This screen's own wording for a name or a need. */
  words?: (text: string) => string;
};

/**
 * Every layout, always in the same place: a live picture of the clip in it, its
 * name, and what it needs from you or takes away.
 */
function FormatWall({ state, wall, videoEl, stickersMap, stickerLoads, playhead, onFocus, sourceAspect, disabled, only, words = (text) => text }: Props) {
  const id = useId();
  const canvasesRef = useRef(new Map<FormatId, HTMLCanvasElement>());
  const latestRef = useRef({ state, wall, videoEl, stickersMap });
  latestRef.current = { state, wall, videoEl, stickersMap };
  const lastDrawRef = useRef(0);
  const [deal, setDeal] = useState(false);

  const draw = useCallback(() => {
    const { state: cur, wall: curWall, videoEl: video, stickersMap: stickers } = latestRef.current;
    if (!video || video.readyState < 2 || video.videoWidth === 0) return;
    lastDrawRef.current = performance.now();
    const { width, height } = getOutputDimensions(cur.aspect);
    const scale = CARD_SCALE * Math.min(2, window.devicePixelRatio || 1);
    const w = Math.max(1, Math.round(width * scale));
    const h = Math.max(1, Math.round(height * scale));
    const t = playhead.get();
    for (const [id, canvas] of canvasesRef.current) {
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;
      // The renderer draws in output pixels; the card scales them down, blur included.
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      renderCompositeFrame(ctx, video, video.videoWidth, video.videoHeight, applyFormat(cur, curWall, id), t, {
        stickersMap: stickers,
        filterScale: w / width,
      });
    }
  }, [playhead]);

  // Any edit, pick, new card or sticker image that finished loading redraws the wall.
  useEffect(() => {
    draw();
  }, [draw, state, wall, videoEl, stickerLoads]);

  // Seek and pause redraw at once; playback redraws a few times a second.
  useEffect(() => {
    if (!videoEl) return;
    const now = () => draw();
    videoEl.addEventListener('seeked', now);
    videoEl.addEventListener('pause', now);
    videoEl.addEventListener('loadeddata', now);
    const stop = playhead.subscribe(() => {
      if (performance.now() - lastDrawRef.current >= PLAYING_REDRAW_MS) draw();
    });
    return () => {
      videoEl.removeEventListener('seeked', now);
      videoEl.removeEventListener('pause', now);
      videoEl.removeEventListener('loadeddata', now);
      stop();
    };
  }, [videoEl, playhead, draw]);

  // Deal the cards in once per clip; CSS skips it under reduced motion.
  const src = videoEl?.getAttribute('src') ?? null;
  useLayoutEffect(() => {
    if (src && src !== dealtSrc) {
      dealtSrc = src;
      setDeal(true);
    }
  }, [src]);
  useEffect(() => {
    if (!deal) return;
    const id = window.setTimeout(() => setDeal(false), DEAL_MS);
    return () => window.clearTimeout(id);
  }, [deal]);

  // Pressed is the card the edit shows; a Pro layout no card makes presses none.
  const shown = formatOfState(state);

  return (
    <div className="cd-wall" role="group" aria-label="Layout" data-deal={deal ? 'true' : undefined}>
      {(only ? FORMATS.filter((f) => only.includes(f.id)) : FORMATS).map((f, i) => (
        <div key={f.id} className="cd-wall__item" style={{ '--i': i } as CSSProperties}>
          <button
            type="button"
            className="cd-tile cd-wall__card"
            disabled={disabled}
            aria-pressed={shown === f.id}
            aria-label={words(f.name)}
            aria-describedby={`${id}-${f.id}`}
            onClick={() => onFocus(f.id)}
          >
            <canvas
              className="cd-wall__shot"
              aria-hidden="true"
              ref={(el) => {
                if (el) canvasesRef.current.set(f.id, el);
                else canvasesRef.current.delete(f.id);
              }}
            />
            <span>{words(f.name)}</span>
            <small id={`${id}-${f.id}`}>{words(cardNeed(f.id, state, wall, sourceAspect))}</small>
          </button>
        </div>
      ))}
    </div>
  );
}

export default memo(FormatWall);
