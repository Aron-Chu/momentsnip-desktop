import { useRef } from 'react';
import type { SaveTrouble } from './editStore';
import type { StickerItem } from './model';
import type { SourceAudio } from './sourceAudio';
import { inDesktop, TAB, WHO } from './here';
import { sourceAudioProblem } from './sourceAudio';
import './engineNotices.css';

type Props = {
  /** What reading the clip's sound found; null while it is being read. */
  sound: SourceAudio | null;
  /** Why the last save of this edit was refused; null when it was saved. */
  saveTrouble: SaveTrouble | null;
  /** Saves it after all; null while there is nowhere to save it. */
  onSave: (() => void) | null;
  /** This browser holds an edit of this clip that this version can't open. */
  newerEdit: boolean;
  /** A font the video is drawn in didn't load, and what to do; empty when they all did. */
  font: string;
  onFont: () => void;
  /** The name of a chosen video that is slow to be read; null when none is. */
  slow: string | null;
  onStay: () => void;
  /** Stickers in this edit that can't be drawn here. */
  stickers: readonly StickerItem[];
  /** Puts another picture in the place of one of them. */
  onSticker: (file: File, instead: string) => void;
  onDropSticker: (id: string) => void;
};

/**
 * Problems the editor says out loud, under the top bar: sound it couldn't read, a font that didn't load,
 * a sticker that can't be drawn,
 * an edit the browser wouldn't keep, one kept from a newer version, and a chosen video that is slow. Each stays until it is no longer true.
 */
export default function EngineNotices({ sound, saveTrouble, onSave, newerEdit, font, onFont, slow, onStay, stickers, onSticker, onDropSticker }: Props) {
  const picture = useRef<HTMLInputElement>(null);
  const [lost] = stickers;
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
      {lost ? (
        <div className="qe-error cd-support qe-notice-sticker" role="alert">
          <span className="grow">
            {WHO} can’t show the sticker “{lost.name}”{stickers.length > 1 ? `, or ${stickers.length - 1} more` : ''}. It is still in your edit, but the video can’t be saved
            with it. Choose another picture, or remove it.
          </span>
          <input ref={picture} type="file" accept="image/png,image/webp,image/jpeg" hidden onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (file) onSticker(file, lost.id);
          }} />
          <button type="button" className="qe-btn sec sm" onClick={() => picture.current?.click()}>Choose a picture</button>
          <button type="button" className="qe-btn sec sm" onClick={() => onDropSticker(lost.id)}>Remove it</button>
        </div>
      ) : null}
      {slow ? (
        <div className="qe-error cd-support qe-notice-slow" role="status">
          <span className="grow">Still reading “{slow}”. Your open clip stays here until it’s ready.</span>
          <button type="button" className="qe-btn sec sm" onClick={onStay}>Stay on this clip</button>
        </div>
      ) : null}
      {newerEdit ? (
        <p className="qe-error cd-support qe-notice-newer" role="status">
          {inDesktop ? 'This computer' : 'This browser'} has an edit of this clip that this version of Tiltup can’t open. It was probably made in a
          newer version. It is kept as it is, and what you do here is saved separately.
        </p>
      ) : null}
      {saveTrouble ? (
        <div className="qe-error cd-support qe-notice-storage" role="alert">
          <span className="grow">
            {saveTrouble === 'other' ? `Another ${TAB} saved its own edit of this clip, so what you do here isn’t being saved.`
              : saveTrouble === 'gone' ? 'The saved edit of this clip was deleted, so what you do here isn’t being saved.'
                : `${WHO} didn’t save your latest change, so it is only in this ${TAB}. Keep the ${TAB} open, or make the clip before you leave.`}
          </span>
          {onSave ? (
            <button type="button" className="qe-btn sec sm" onClick={onSave}>
              {saveTrouble === 'other' ? 'Keep this one instead' : saveTrouble === 'gone' ? 'Save it again' : 'Try again'}
            </button>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
