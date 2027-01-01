import type { AutoCaptionStatus } from './autoCaptions';

/** The speech model never arrived, which is no fault of the browser's. */
export const CAPTION_MODEL_DOWNLOAD_FAILED =
  'Couldn’t download the English speech model. Check your connection and try again, add captions by hand, or import an .srt or .vtt file.';

/** How making captions is going, in the same words on every screen. `text` is null while there is nothing to say. */
export function captioning(status: AutoCaptionStatus): { busy: boolean; text: string | null; failed?: true; heardNothing?: true } {
  switch (status.state) {
    case 'loading':
      return { busy: true, text: status.progress === undefined || status.progress >= 100 ? 'Getting ready…' : `Getting the speech model, ${status.progress}%` };
    case 'transcribing':
      return { busy: true, text: status.progress ? `Listening to your clip, ${status.progress}%` : 'Listening to your clip…' };
    case 'done':
      return status.lineCount ? { busy: false, text: null } : { busy: false, text: 'I didn’t hear any English in this clip.', heardNothing: true };
    case 'error':
      // What went wrong. What to do about it is on the buttons beside it.
      return { busy: false, failed: true, text: status.message === CAPTION_MODEL_DOWNLOAD_FAILED ? 'Couldn’t download the English speech model. Check your connection.' : status.message.split(/(?<=\.) /)[0] };
    default:
      return { busy: false, text: null };
  }
}
