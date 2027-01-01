import { getOutputDimensions, pipCornerBox, stackedBands, type NormalizedRect, type QuickEditorState } from '../features/quickEditor/model.js';
import { gameBandAspect } from '../features/quickEditor/stageFrame.js';

const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Width over height, in parts of the original, of what each box fills in the video. */
export function boxShapes(state: QuickEditorState, sourceAspect: number): { game: number | null; cam: number | null } {
  const { width, height } = getOutputDimensions(state.aspect);
  const game = gameBandAspect(state, sourceAspect);
  let cam: number | null = null;
  if (state.layoutMode === 'pip_corner') { const box = pipCornerBox(state.pipScale, width, height); cam = box.w / box.h; }
  else if (state.layoutMode !== 'blur_fit' && state.layoutMode !== 'fill_crop') { const band = stackedBands(state, height, width, sourceAspect).cam; cam = band.h > 0 ? width / band.h : null; }
  return { game: game && game / sourceAspect, cam: cam && cam / sourceAspect };
}

/** The middle of a box that the video really shows, because it fills its place edge to edge. */
export function keptPart(r: NormalizedRect, shape: number | null): NormalizedRect {
  if (!shape) return r;
  const w = Math.min(r.w, r.h * shape);
  const h = w / shape;
  return { x: clamp(r.x + (r.w - w) / 2, 0, Math.max(0, 1 - w)), y: clamp(r.y + (r.h - h) / 2, 0, Math.max(0, 1 - h)), w, h };
}

/** A box pulled by a corner, held to its shape. The corner across from the hand stays where it is. */
export function heldShape(was: NormalizedRect, to: NormalizedRect, shape: number | null): NormalizedRect {
  const near = (a: number, b: number) => Math.abs(a - b) < 1e-4;
  if (!shape || (near(was.w, to.w) && near(was.h, to.h))) return to;
  const fromLeft = near(was.x, to.x);
  const fromTop = near(was.y, to.y);
  const wide = Math.abs(to.w - was.w) >= Math.abs(to.h - was.h) * shape ? to.w : to.h * shape;
  const roomX = fromLeft ? 1 - was.x : was.x + was.w;
  const roomY = fromTop ? 1 - was.y : was.y + was.h;
  const w = clamp(wide, Math.min(0.05, roomX), Math.min(roomX, roomY * shape));
  const h = w / shape;
  return { x: fromLeft ? was.x : was.x + was.w - w, y: fromTop ? was.y : was.y + was.h - h, w, h };
}
