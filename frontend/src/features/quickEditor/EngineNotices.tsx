import type { SourceAudio } from './sourceAudio';
import { inDesktop, TAB, WHO } from './here';
import { sourceAudioProblem } from './sourceAudio';
import './engineNotices.css';

type Props = {
  /** What reading the clip's sound found; null while it is being read. */
  sound: SourceAudio | null;
  /** The browser refused the last save of this edit. */
  saveFailed: boolean;
  /** This browser holds an edit of this clip that this version can't open. */
  newerEdit: boolean;
  /** A font the video is drawn in didn't load, and what to do; empty when they all did. */
  font: string;
  onFont: () => void;
};

/**
 * Problems the editor says out loud, under the top bar: sound it couldn't read, a font that didn't load,
 * an edit the browser wouldn't keep, and one kept from a newer version. Each stays until it is no longer true.
 */
export default function EngineNotices({ sound, saveFailed, newerEdit, font, onFont }: Props) {
  const problem = sound ? sourceAudioProblem(sound) : null;
  return (
    <>
      {problem ? (
        <p className="qe-error cd-support qe-notice-audio" role="alert">
          {problem} The preview plays without it, and Export asks before making a clip with no sound.
        </p>
      ) : null}
      {font ? (
        <div className="qe-error cd-support qe-notice-font" role="alert">
          <span className="grow">{font} Until it loads, the preview shows another font and the video can’t be saved.</span>
          <button type="button" className="qe-btn sec sm" onClick={onFont}>Try again</button>
        </div>
      ) : null}
      {newerEdit ? (
        <p className="qe-error cd-support qe-notice-newer" role="status">
          {inDesktop ? 'This computer' : 'This browser'} has an edit of this clip that this version of Tiltup can’t open. It was probably made in a
          newer version. It is kept as it is, and what you do here is saved separately.
        </p>
      ) : null}
      {saveFailed ? (
        <p className="qe-error cd-support qe-notice-storage" role="alert">
          {WHO} didn’t save your latest change, so it is only in this {TAB}. Keep the {TAB} open, or make the
          clip before you leave.
        </p>
      ) : null}
    </>
  );
}
