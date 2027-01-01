import { memo, useRef } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { FORMATS, SIZE_RANGE } from './formats';
import type { FormatId } from './formats';
import { clamp, getOutputDimensions, pipCornerBox, stackedBands } from './model';
import type { QuickEditorState } from './model';

type Props = {
  state: QuickEditorState;
  focused: FormatId;
  onBegin: () => void;
  onDrag: (value: number) => void;
  onEnd: () => void;
};

/** Arrow keys move the size by one percent. */
const KEY_STEP = 0.01;

/**
 * The one size control on the large preview. On the stacked cards it is the
 * border between cam and gameplay and sets the cam's share; on the corner cam
 * it is a handle on the box's left edge and sets its width. The cardless
 * formats have no line.
 */
function DragLine({ state, focused, onBegin, onDrag, onEnd }: Props) {
  const grabRef = useRef<number | null>(null);
  const size = FORMATS.find((f) => f.id === focused)?.size ?? null;
  if (!size) return null;

  const range = SIZE_RANGE[size];
  const value = clamp(size === 'split' ? state.camSplitRatio : state.pipScale, range.min, range.max);
  const { width, height } = getOutputDimensions(state.aspect);
  const camBelow = state.layoutMode === 'stacked_game_top';

  // Where the line sits, as a share of the phone, and the size a pointer there gives.
  let style: CSSProperties;
  let at: number;
  let valueAt: (pos: number) => number;
  if (size === 'split') {
    const cam = stackedBands({ ...state, camSplitRatio: value }, height).cam;
    at = (camBelow ? cam.y : cam.y + cam.h) / height;
    valueAt = (pos) => (camBelow ? 1 - pos : pos);
    style = { top: `${at * 100}%` };
  } else {
    const box = pipCornerBox(value, width, height);
    const right = (box.x + box.w) / width;
    at = box.x / width;
    valueAt = (pos) => right - pos;
    style = { left: `${at * 100}%`, top: `${(box.y / height) * 100}%`, height: `${(box.h / height) * 100}%` };
  }

  const pointerPos = (e: ReactPointerEvent<HTMLDivElement>) => {
    const phone = e.currentTarget.parentElement?.getBoundingClientRect();
    if (!phone) return at;
    return size === 'split'
      ? (e.clientY - phone.top) / Math.max(1, phone.height)
      : (e.clientX - phone.left) / Math.max(1, phone.width);
  };

  const dragTo = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (grabRef.current === null) return;
    const next = clamp(valueAt(pointerPos(e) - grabRef.current), range.min, range.max);
    onDrag(Number(next.toFixed(3)));
  };

  const endDrag = () => {
    if (grabRef.current === null) return;
    grabRef.current = null;
    onEnd();
  };

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const next =
      e.key === 'ArrowUp' || e.key === 'ArrowRight'
        ? value + KEY_STEP
        : e.key === 'ArrowDown' || e.key === 'ArrowLeft'
          ? value - KEY_STEP
          : e.key === 'Home'
            ? range.min
            : e.key === 'End'
              ? range.max
              : null;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    const clamped = Number(clamp(next, range.min, range.max).toFixed(2));
    if (clamped === value) return;
    onBegin();
    onDrag(clamped);
    onEnd();
  };

  const label = size === 'split' ? 'Camera share' : 'Corner camera width';
  const percent = Math.round(value * 100);

  return (
    <div
      className="cd-dragline"
      data-axis={size === 'split' ? 'y' : 'x'}
      style={style}
      role="slider"
      tabIndex={0}
      aria-label={label}
      aria-orientation={size === 'split' ? 'vertical' : 'horizontal'}
      aria-valuemin={Math.round(range.min * 100)}
      aria-valuemax={Math.round(range.max * 100)}
      aria-valuenow={percent}
      aria-valuetext={`${percent}%`}
      title={size === 'split' ? 'Drag to size the cam' : 'Drag to size the corner cam'}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        // Cancelling the press stops the browser focusing the line, so take focus here: arrows then reach it.
        e.currentTarget.focus({ preventScroll: true });
        e.currentTarget.setPointerCapture(e.pointerId);
        // Keep the grab point under the pointer, so pressing the line does not jump it.
        grabRef.current = pointerPos(e) - at;
        onBegin();
      }}
      onPointerMove={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId)) dragTo(e);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
      onKeyDown={onKeyDown}
    >
      <span className="cd-dragline__grip" aria-hidden="true" />
    </div>
  );
}

export default memo(DragLine);
