import { memo, useEffect, useId, useRef, useState } from 'react';
import type { KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { clamp, isStackedLayout, normalizeRect } from './model';
import type { NormalizedRect, QuickEditorState } from './model';
import type { PlayheadStore } from './playhead';
import type { CropRole } from './SourceCropStage';
import { boxWords } from './formats';
import type { PlacedBox } from './formats';
import { gamePan, placeGame, visibleGameRect, withGamePan } from './stageFrame';
import { StageIcon } from './StageIcons';

type Props = {
  videoEl: HTMLVideoElement | null;
  playhead: PlayheadStore;
  state: QuickEditorState;
  /** The source's width and height in pixels; 0 until the video has loaded. */
  sourceWidth: number;
  sourceHeight: number;
  /** The camera box on show is still where the editor put it. */
  askCamera: boolean;
  onBeginChange: () => void;
  /** `live` during a drag (one undo step for the whole drag), false for a key press. */
  onCropChange: (role: CropRole, rect: NormalizedRect, live: boolean) => void;
  /** The camera box was moved or resized by hand, and let go here. */
  onPlaced: (role: CropRole, rect: NormalizedRect) => void;
  onReset: () => void;
  /** Opens another video in place of this one. */
  fileName?: string;
  onReplace: () => void;
};

type Drag = { role: 'game' | 'cam'; kind: 'move' | 'resize'; x0: number; y0: number; origin: NormalizedRect; started: boolean };

const DRAG_SLOP_PX = 3;
/** The canvas the source is drawn on; the frame scales it. */
const DRAW_WIDTH = 960;

/**
 * The source as it is, with the part each layout keeps: the game frame the
 * renderer crops (drag it, or use the arrow keys) and the camera box. The
 * editor finds no cameras: the box is the sample's known inset or one the
 * visitor places.
 */
function StageSource({
  videoEl,
  playhead,
  state,
  sourceWidth,
  sourceHeight,
  askCamera,
  onBeginChange,
  onCropChange,
  onPlaced,
  onReset,
  onReplace,
  fileName,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameRef = useRef<HTMLDivElement | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const hintId = useId();
  const camHelpId = useId();
  const aspect = sourceWidth > 0 && sourceHeight > 0 ? sourceWidth / sourceHeight : 16 / 9;
  const stateRef = useRef(state);
  stateRef.current = state;

  // The still follows the video: each new frame, each seek, and every playhead move while playing.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !videoEl) return;
    const draw = () => {
      if (videoEl.readyState < 2 || videoEl.videoWidth === 0) return;
      const scale = Math.min(1, DRAW_WIDTH / Math.max(videoEl.videoWidth, videoEl.videoHeight));
      const w = Math.max(1, Math.round(videoEl.videoWidth * scale));
      const h = Math.max(1, Math.round(videoEl.videoHeight * scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      canvas.getContext('2d')?.drawImage(videoEl, 0, 0, w, h);
    };
    draw();
    let frame = 0;
    const later = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        draw();
      });
    };
    videoEl.addEventListener('loadeddata', draw);
    videoEl.addEventListener('seeked', draw);
    const stop = playhead.subscribe(later);
    return () => {
      videoEl.removeEventListener('loadeddata', draw);
      videoEl.removeEventListener('seeked', draw);
      if (frame) cancelAnimationFrame(frame);
      stop();
    };
  }, [videoEl, playhead]);

  useEffect(() => {
    if (!drag) return;
    let started = drag.started;
    const onMove = (e: PointerEvent) => {
      const box = frameRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0) return;
      if (!started) {
        if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < DRAG_SLOP_PX) return;
        started = true;
        onBeginChange();
      }
      const dx = (e.clientX - drag.x0) / box.width;
      const dy = (e.clientY - drag.y0) / box.height;
      const o = drag.origin;
      if (drag.role === 'game') {
        onCropChange('game', placeGame(stateRef.current, aspect, o.x + dx, o.y + dy).gameRect, true);
      } else if (drag.kind === 'move') {
        onCropChange('cam', normalizeRect({ ...o, x: o.x + dx, y: o.y + dy }), true);
      } else {
        onCropChange(
          'cam',
          normalizeRect({ ...o, w: clamp(o.w + dx, 0.05, 1 - o.x), h: clamp(o.h + dy, 0.05, 1 - o.y) }),
          true,
        );
      }
    };
    const onUp = () => {
      setDrag(null);
      if (started && drag.role === 'cam') onPlaced('cam', stateRef.current.camRect);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
    return () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
  }, [drag, aspect, onBeginChange, onCropChange, onPlaced]);

  const shown = visibleGameRect(state, aspect);
  const pan = shown ? gamePan(shown) : null;
  const camLayout = isStackedLayout(state.layoutMode) || state.layoutMode === 'pip_corner';
  const camRect = state.camRect;
  const frameName = camLayout ? 'Game' : 'Crop';

  const hint = !camLayout
    ? 'Drag the frame to choose what stays.'
    : askCamera
      ? 'Drag the camera box onto your camera. Tiltup doesn’t look for it.'
      : 'Drag the game frame to change the crop, or the camera box to move it.';

  const begin = (e: ReactPointerEvent, role: Drag['role'], kind: Drag['kind'], origin: NormalizedRect) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    (e.currentTarget as HTMLElement).focus({ preventScroll: true });
    setDrag({ role, kind, x0: e.clientX, y0: e.clientY, origin, started: false });
  };

  const onFrameKey = (e: ReactKeyboardEvent) => {
    if (!pan) return;
    const steps: Record<string, number> = {
      ArrowRight: 1,
      ArrowUp: 1,
      ArrowLeft: -1,
      ArrowDown: -1,
      PageUp: 10,
      PageDown: -10,
    };
    let value: number | null = null;
    if (e.key in steps) value = pan.value + steps[e.key];
    else if (e.key === 'Home') value = 0;
    else if (e.key === 'End') value = 100;
    if (value === null) return;
    e.preventDefault();
    const next = withGamePan(state, aspect, clamp(value, 0, 100));
    if (next !== state) onCropChange('game', next.gameRect, false);
  };

  const onCamKey = (e: ReactKeyboardEvent) => {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-0.01, 0],
      ArrowRight: [0.01, 0],
      ArrowUp: [0, -0.01],
      ArrowDown: [0, 0.01],
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    const r = camRect;
    const next = e.shiftKey
      ? normalizeRect({ ...r, w: clamp(r.w + move[0], 0.05, 1 - r.x), h: clamp(r.h + move[1], 0.05, 1 - r.y) })
      : normalizeRect({ ...r, x: r.x + move[0], y: r.y + move[1] });
    onCropChange('cam', next, false);
    onPlaced('cam', next);
  };

  const box = (r: NormalizedRect) => ({
    left: `${r.x * 100}%`,
    top: `${r.y * 100}%`,
    width: `${r.w * 100}%`,
    height: `${r.h * 100}%`,
  });

  return (
    <section className="st-source st-card" data-whole={state.layoutMode === 'blur_fit' || undefined} aria-labelledby={`${hintId}-title`}>
      <div className="st-rowhead">
        <h2 id={`${hintId}-title`}>Source</h2>
        <button type="button" className="st-replace" aria-label="Replace video" title="Open another video" onClick={onReplace}>
          <StageIcon name="open" />
          <span aria-hidden="true">Replace</span>
        </button>
      </div>
      <div
        ref={frameRef}
        className="st-frame st-srcframe"
        data-dragging={drag ? 'true' : undefined}
        style={{ aspectRatio: `${sourceWidth || 16} / ${sourceHeight || 9}`,
          '--st-input-aspect': (sourceWidth || 16) / (sourceHeight || 9) } as React.CSSProperties}
      >
        <canvas ref={canvasRef} aria-hidden="true" />
        {shown && pan ? (
          <div
            className="st-crop"
            role="slider"
            tabIndex={0}
            aria-label={camLayout ? 'Game frame position' : 'Crop position'}
            aria-orientation={pan.axis === 'x' ? 'horizontal' : 'vertical'}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={pan.value}
            aria-valuetext={`${pan.value} percent`}
            aria-describedby={hintId}
            style={box(shown)}
            onPointerDown={(e) => begin(e, 'game', 'move', shown)}
            onKeyDown={onFrameKey}
          >
            <span className="st-grip" aria-hidden="true">
              <StageIcon name={pan.axis === 'x' ? 'move' : 'moveY'} />
            </span>
            <b className="st-pin" aria-hidden="true">
              {frameName}
            </b>
          </div>
        ) : null}
        {camLayout ? (
          <div
            className="st-cam"
            data-ask={askCamera || undefined}
            role="group"
            tabIndex={0}
            aria-label="Camera box"
            aria-describedby={camHelpId}
            style={box(camRect)}
            onPointerDown={(e) => begin(e, 'cam', 'move', camRect)}
            onKeyDown={onCamKey}
          >
            <b className="st-pin" aria-hidden="true">
              Camera
            </b>
            <span
              className="st-cam__size"
              aria-hidden="true"
              onPointerDown={(e) => begin(e, 'cam', 'resize', camRect)}
            />
          </div>
        ) : null}
      </div>
      <div className="tu-source-meta">
        {fileName && <bdi title={fileName}>{fileName}</bdi>}
        {sourceWidth > 0 && <span>{sourceWidth} × {sourceHeight}</span>}
      </div>
      <span id={camHelpId} hidden>
        Arrow keys move the camera box; Shift with the arrow keys changes its size.
      </span>
      {state.layoutMode !== 'blur_fit' && (
        <div className="st-below">
          <div>
            <StageIcon name={pan?.axis === 'y' ? 'moveY' : 'move'} />
            <p id={hintId}>{hint}</p>
          </div>
          <button type="button" className="st-reset" onClick={onReset}>
            <StageIcon name="reset" />
            Reset
          </button>
        </div>
      )}
    </section>
  );
}

export default memo(StageSource);

/**
 * Adjust boxes, in the source panel's place: every box the layout uses (the
 * HUD strip too), with what goes with them. A box nobody has placed yet is
 * asked about here, and the button says it is right.
 */
export function StageCropPanel({
  missing,
  onDone,
  children,
  tools,
}: {
  missing: readonly PlacedBox[];
  onDone: () => void;
  children: ReactNode;
  tools?: ReactNode;
}) {
  const onto = missing.length === 2 ? 'them onto your camera and HUD' : missing[0] === 'hud' ? 'it onto your HUD' : 'it onto your camera';
  const title = missing.length ? `Place the ${boxWords(missing)}` : 'Adjust boxes';
  return (
    <section className="st-source st-card st-cropping" aria-label={title}>
      <div className="st-rowhead">
        <h2>{title}</h2>
        <button type="button" className="st-quiet" onClick={onDone}>
          <StageIcon name="tick" />
          {missing.length === 2 ? 'Use these boxes' : missing.length ? 'Use this box' : 'Done adjusting'}
        </button>
      </div>
      <p className="st-note" role="status">
        {missing.length
          ? `Drag ${onto}, or use the arrow keys. Tiltup doesn’t look for ${missing.length === 2 ? 'them' : 'it'}.`
          : 'Drag a box, or its corner to resize it. Arrow keys move the picked box; with Shift they resize it.'}
      </p>
      <div className="st-cropstage">{children}</div>
      {tools}
    </section>
  );
}
