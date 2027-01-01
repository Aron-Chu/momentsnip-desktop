import { memo, useEffect, useId, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { clamp, normalizeRect } from './model';
import type { NormalizedRect } from './model';

export type CropRole = 'cam' | 'game' | 'hud';

type Props = {
  videoEl: HTMLVideoElement | null;
  /** Changes whenever the video shows a new frame, so the still redraws. */
  frameKey: number;
  camRect: NormalizedRect;
  gameRect: NormalizedRect;
  showCamBox: boolean;
  /** The optional HUD box; null hides it. */
  hudRect: NormalizedRect | null;
  /** The layout keeps only what is in the boxes, so the rest is shown as cut away. */
  showCutAway?: boolean;
  /** Saves one undo step before a drag starts changing a box. */
  onBeginChange: () => void;
  /** `live` is true during a drag (no undo step each move), false for a key nudge. */
  onChange: (role: CropRole, rect: NormalizedRect, live: boolean) => void;
  /** A box was moved or resized by hand, and let go here. */
  onPlaced: (role: CropRole, rect: NormalizedRect) => void;
  /** Always on screen rather than a step of its own, so it takes no focus when it appears. */
  quietMount?: boolean;
  /** What the boxes are called here, where that isn't Camera, Game and HUD. */
  names?: Record<CropRole, string>;
  /** Without the line of pixel sizes under the picture. */
  plain?: boolean;
};

type Drag = {
  role: CropRole;
  kind: 'move' | 'resize';
  x0: number;
  y0: number;
  origin: NormalizedRect;
  started: boolean;
};

/** Box centres within this share of the frame pull onto the frame's centre line. */
const CENTRE_SNAP = 0.015;
const DRAG_SLOP_PX = 3;
const NAMED_RATIOS: Array<[string, number]> = [
  ['16:9', 16 / 9],
  ['4:3', 4 / 3],
  ['1:1', 1],
  ['3:4', 3 / 4],
  ['9:16', 9 / 16],
];

function ratioLabel(w: number, h: number): string {
  if (w <= 0 || h <= 0) return '';
  const r = w / h;
  const named = NAMED_RATIOS.find(([, value]) => Math.abs(r / value - 1) < 0.02);
  return named ? named[0] : `${r.toFixed(2)}:1`;
}

const LABELS: Record<CropRole, string> = { cam: 'Camera', game: 'Game', hud: 'HUD' };

function SourceCropStage({
  videoEl,
  frameKey,
  camRect,
  gameRect,
  showCamBox,
  hudRect,
  showCutAway = false,
  onBeginChange,
  onChange,
  onPlaced,
  quietMount = false,
  names = LABELS,
  plain = false,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [selectedRole, setSelectedRole] = useState<CropRole>(showCamBox ? 'cam' : 'game');
  const [drag, setDrag] = useState<Drag | null>(null);
  const [guides, setGuides] = useState<{ x: boolean; y: boolean }>({ x: false, y: false });
  const cutMaskId = `qe-crop-cut-${useId().replace(/[^\w-]/g, '')}`;

  const rectFor = (role: CropRole): NormalizedRect =>
    role === 'cam' ? camRect : role === 'hud' && hudRect ? hudRect : gameRect;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !videoEl || videoEl.videoWidth === 0) return;
    canvas.width = videoEl.videoWidth;
    canvas.height = videoEl.videoHeight;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
  }, [videoEl, frameKey]);

  const rectRef = useRef(rectFor);
  rectRef.current = rectFor;
  // The latest handlers, read when they are needed: a new one in the middle of a drag must not start the drag again.
  const on = useRef({ begin: onBeginChange, change: onChange, placed: onPlaced });
  on.current = { begin: onBeginChange, change: onChange, placed: onPlaced };

  // The box this step is about takes the focus: the camera, or the only box there is.
  useEffect(() => {
    if (quietMount) return;
    containerRef.current
      ?.querySelector<HTMLElement>('.qe-crop-box[data-selected="true"]')
      ?.focus({ preventScroll: true });
    // The whole step comes into view: its name, the picture and the button that finishes it.
    (containerRef.current?.closest('section') ?? containerRef.current)?.scrollIntoView({ block: 'nearest' });
  }, [quietMount]);

  useEffect(() => {
    if (!drag) return;
    let started = drag.started;

    const handleMove = (e: PointerEvent) => {
      const box = containerRef.current?.getBoundingClientRect();
      if (!box || box.width <= 0 || box.height <= 0) return;
      if (!started) {
        if (Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < DRAG_SLOP_PX) return;
        started = true;
        on.current.begin();
      }
      const dx = (e.clientX - drag.x0) / box.width;
      const dy = (e.clientY - drag.y0) / box.height;
      const o = drag.origin;

      if (drag.kind === 'move') {
        let next = normalizeRect({ x: o.x + dx, y: o.y + dy, w: o.w, h: o.h });
        const snapX = Math.abs(next.x + next.w / 2 - 0.5) < CENTRE_SNAP;
        const snapY = Math.abs(next.y + next.h / 2 - 0.5) < CENTRE_SNAP;
        if (snapX) next = { ...next, x: 0.5 - next.w / 2 };
        if (snapY) next = { ...next, y: 0.5 - next.h / 2 };
        setGuides((g) => (g.x === snapX && g.y === snapY ? g : { x: snapX, y: snapY }));
        on.current.change(drag.role, next, true);
      } else {
        on.current.change(
          drag.role,
          normalizeRect({
            x: o.x,
            y: o.y,
            w: clamp(o.w + dx, 0.08, 1 - o.x),
            h: clamp(o.h + dy, 0.08, 1 - o.y),
          }),
          true,
        );
      }
    };

    const handleUp = () => {
      setDrag(null);
      setGuides({ x: false, y: false });
      if (started) on.current.placed(drag.role, rectRef.current(drag.role));
    };

    window.addEventListener('pointermove', handleMove);
    window.addEventListener('pointerup', handleUp);
    window.addEventListener('pointercancel', handleUp);
    return () => {
      window.removeEventListener('pointermove', handleMove);
      window.removeEventListener('pointerup', handleUp);
      window.removeEventListener('pointercancel', handleUp);
    };
  }, [drag]);

  // Arrow keys move the box; with Shift, or from its corner, they change its size.
  const handleKey = (role: CropRole, resize: boolean, e: ReactKeyboardEvent) => {
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-0.01, 0],
      ArrowRight: [0.01, 0],
      ArrowUp: [0, -0.01],
      ArrowDown: [0, 0.01],
    };
    const move = moves[e.key];
    if (!move) return;
    e.preventDefault();
    e.stopPropagation();
    const r = rectFor(role);
    const next = normalizeRect(
      resize || e.shiftKey
        ? { ...r, w: clamp(r.w + move[0], 0.08, 1 - r.x), h: clamp(r.h + move[1], 0.08, 1 - r.y) }
        : { ...r, x: r.x + move[0], y: r.y + move[1] },
    );
    onChange(role, next, false);
    onPlaced(role, next);
  };

  const begin = (e: ReactPointerEvent, role: CropRole, kind: Drag['kind']) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    setSelectedRole(role);
    setDrag({ role, kind, x0: e.clientX, y0: e.clientY, origin: rectFor(role), started: false });
  };

  const renderBox = (role: CropRole) => {
    const rect = rectFor(role);
    const selected = selectedRole === role;
    return (
      <div
        key={role}
        className="qe-crop-box"
        data-role={role}
        data-selected={selected ? 'true' : undefined}
        tabIndex={0}
        role="region"
        aria-label={`${names[role]} crop box (drag or arrow keys to nudge)`}
        style={{
          left: `${rect.x * 100}%`,
          top: `${rect.y * 100}%`,
          width: `${rect.w * 100}%`,
          height: `${rect.h * 100}%`,
        }}
        onFocus={() => setSelectedRole(role)}
        onKeyDown={(e) => handleKey(role, false, e)}
        onPointerDown={(e) => begin(e, role, 'move')}
      >
        {selected ? (
          <>
            <span className="qe-crop-thirds" aria-hidden="true" />
            <span className="qe-marks" aria-hidden="true">
              <span />
              <span />
              <span />
              <span />
            </span>
          </>
        ) : null}
        <span className="qe-crop-tag">{names[role]}</span>
        <button
          type="button"
          className="qe-crop-handle"
          aria-label={`Resize ${names[role]} crop box`}
          title="Drag, or use the arrow keys"
          onKeyDown={(e) => handleKey(role, true, e)}
          onPointerDown={(e) => begin(e, role, 'resize')}
        />
      </div>
    );
  };

  const vw = videoEl?.videoWidth ?? 0;
  const vh = videoEl?.videoHeight ?? 0;
  const shown = rectFor(selectedRole);
  const pxW = Math.round(shown.w * vw);
  const pxH = Math.round(shown.h * vh);

  return (
    <div className="qe-crop" style={vw > 0 && vh > 0 ? ({ '--qe-src-ar': vw / vh } as CSSProperties) : undefined}>
      <div ref={containerRef} className="qe-crop-wrap" data-dragging={drag ? 'true' : undefined}>
        <canvas ref={canvasRef} className="qe-crop-canvas" />
        {showCutAway ? (
          <svg className="qe-crop-cut" viewBox="0 0 1 1" preserveAspectRatio="none" aria-hidden="true">
            <defs>
              <mask id={cutMaskId}>
                <rect width="1" height="1" fill="white" />
                {[gameRect, ...(showCamBox ? [camRect] : []), ...(hudRect ? [hudRect] : [])].map((r, i) => (
                  <rect key={i} x={r.x} y={r.y} width={r.w} height={r.h} fill="black" />
                ))}
              </mask>
            </defs>
            <rect className="qe-crop-cut__fill" width="1" height="1" mask={`url(#${cutMaskId})`} />
          </svg>
        ) : null}
        {renderBox('game')}
        {showCamBox ? renderBox('cam') : null}
        {hudRect ? renderBox('hud') : null}
        {guides.x ? <span className="qe-crop-guide" data-axis="x" aria-hidden="true" /> : null}
        {guides.y ? <span className="qe-crop-guide" data-axis="y" aria-hidden="true" /> : null}
      </div>
      {vw > 0 && !plain ? (
        <p className="qe-crop-readout">
          <span className="qe-crop-readout__role">{names[selectedRole]}</span>
          <span>
            {pxW} × {pxH} px
          </span>
          <span>{ratioLabel(pxW, pxH)}</span>
          <span className="qe-crop-readout__src">
            of {vw} × {vh}
          </span>
        </p>
      ) : null}
    </div>
  );
}

export default memo(SourceCropStage);
