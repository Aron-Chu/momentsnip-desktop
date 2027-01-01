import { type MissingFootage, missingFootageCopy } from './footage';
import type { EditSession } from './editStore';
import { inDesktop, TAB, WHO } from './here';
import { SPEECH_MODEL } from './speechModel';

/** A question the editor asks before something that can't be taken back. */
export type EngineQuestion =
  /** The opened file lacks some of its picture or sound: use what is there? Asked before any editing. */
  | { kind: 'missing'; loadId: number; missing: MissingFootage; use: () => void }
  /** Fetch the speech model and make captions? `replaces`: there are lines already, and they would go. */
  | { kind: 'speech'; loadId: number; replaces: boolean }
  /** The clip's sound failed to read: make the MP4 without it? Asked for one opened clip only. */
  | { kind: 'silent'; loadId: number; includeCaptions: boolean; smaller: boolean; problem: string }
  /** Start fresh, or keep the edit made since opening: either way the saved edit goes. */
  | { kind: 'fresh' }
  /** Save this edit over `kept`, another tab's edit of the same clip? `again`: that tab saved once more before the last yes landed. */
  | { kind: 'over'; loadId: number; kept: EditSession; again: boolean }
  /** Another clip would replace a change the browser didn't save. */
  | { kind: 'replace'; open: () => void };

export type QuestionCopy = { title: string; body: string; cancelLabel: string; confirmLabel: string };

/** The words for each question. `edited`: the clip was changed after it opened, before the saved edit was answered. */
export function questionCopy(question: EngineQuestion, edited: boolean): QuestionCopy {
  switch (question.kind) {
    case 'missing':
      return missingFootageCopy(question.missing);
    case 'speech':
      return {
        title: 'Make captions from what’s said?',
        body: `This works for English only. The first time, ${inDesktop ? 'Tiltup' : 'your browser'} downloads a ${SPEECH_MODEL.megabytes} MB speech model from huggingface.co. That site sees your network address, but not your clip: your video and sound stay on this device.${question.replaces ? ' The captions you have now are replaced.' : ''}`,
        cancelLabel: 'Not now',
        confirmLabel: 'Allow and make captions',
      };
    case 'silent':
      return {
        title: 'Make this clip without its sound?',
        body: `${question.problem} If you go on, the MP4 has none of the video’s own sound. Music and sound effects you added stay in. Your edit stays as it is either way.`,
        cancelLabel: 'Keep editing',
        confirmLabel: 'Make it without sound',
      };
    case 'fresh':
      return {
        title: 'Delete the saved edit?',
        body: edited
          ? 'Your changes since opening this clip stay, and the edit this browser kept from before is deleted. You can’t get it back.'
          : 'The edit this browser kept for this clip is deleted, with any post text you wrote, and the clip starts from the beginning. You can’t get it back.',
        cancelLabel: 'Go back',
        confirmLabel: 'Delete it',
      };
    case 'over':
      return {
        title: 'Keep this edit instead?',
        body: `${question.again ? `The other ${TAB} has saved again since you were asked, so nothing was replaced.` : `Another ${TAB} saved its own edit of this clip.`} Keeping this one deletes that one. You can’t get it back.`,
        cancelLabel: 'Go back',
        confirmLabel: 'Keep this one',
      };
    case 'replace':
      return {
        title: 'Open another clip?',
        body: `${WHO} didn’t save your latest change to this clip, so it is only in this ${TAB}. Opening another clip loses it.`,
        cancelLabel: 'Stay on this clip',
        confirmLabel: 'Open the other clip',
      };
  }
}
