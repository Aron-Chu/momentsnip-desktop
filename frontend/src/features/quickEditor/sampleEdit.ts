/**
 * The sample's starting edit, as the approved Stage design shows it: Camera on
 * top using the inset this file knows about (the editor finds no cameras), the
 * landscape to the right, and one short caption. Only the built-in sample gets
 * it; an opened file starts on the whole picture with no camera marked.
 */
import { applyFormat, confirmBoxes, focusCard, setCardSize } from './formats.js';
import type { WallState } from './formats.js';
import { nextEditorId, totalOutputDuration } from './model.js';
import type { NormalizedRect, QuickEditorState } from './model.js';
import { resetFraming } from './stageFrame.js';

/** Where the camera inset sits in the sample, measured on its 1920 × 1080 frame. */
export const SAMPLE_CAMERA: NormalizedRect = {
  x: 112 / 1920,
  y: 737 / 1080,
  w: 361 / 1920,
  h: 272 / 1080,
};

/** The sample's starting frame: the landscape 73% along, the camera taking 42% of the height. */
export const SAMPLE_FRAMING = { pan: 73, split: 0.42 };

export const SAMPLE_CAPTION = 'Wait for it';

/** Where Reset puts a clip's framing: the sample's own start, or a centred frame for an opened file. */
export function framingStart(isSample: boolean): { pan: number; split: number } {
  return isSample ? SAMPLE_FRAMING : { pan: 50, split: 0.36 };
}

/** The sample's starting edit and wall, from a fresh edit of the sample. */
export function seedSampleEdit(
  state: QuickEditorState,
  wall: WallState,
  sourceAspect: number,
): { state: QuickEditorState; wall: WallState } {
  const seededWall = setCardSize(focusCard(wall, 'cam_top'), 'cam_top', SAMPLE_FRAMING.split);
  let next = applyFormat({ ...state, camRect: { ...SAMPLE_CAMERA } }, seededWall, 'cam_top');
  next = resetFraming(next, sourceAspect, SAMPLE_FRAMING);
  next = {
    ...next,
    captions: {
      ...next.captions,
      enabled: true,
      style: 'karaoke_box',
      highlightColor: '#b9a2ff',
      // As the approved scene shows it: 96 px on the 1080-wide frame.
      fontSize: 96,
      yRatio: SAMPLE_FRAMING.split,
      lines: [{ id: nextEditorId('cap'), start: 0, end: totalOutputDuration(next), text: SAMPLE_CAPTION }],
    },
  };
  // The sample's camera inset is known, so its box counts as placed.
  return { state: next, wall: confirmBoxes(setCardSize(seededWall, 'cam_top', next.camSplitRatio), next) };
}
