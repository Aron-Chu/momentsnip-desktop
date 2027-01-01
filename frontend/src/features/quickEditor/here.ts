/**
 * Where the editor is running, for the sentences that name it. Momentsnip Desktop shows the same
 * editor in a window of its own, where "this browser" and "this tab" mean nothing.
 */
export const inDesktop = import.meta.env?.MODE === 'desktop';
export const WHO = inDesktop ? 'Tiltup' : 'This browser';
export const HERE = inDesktop ? 'on this computer' : 'in this browser';
export const TAB = inDesktop ? 'window' : 'tab';
/** Tiltup's own guides, the common problems and how to write to us. */
export const HELP_PAGE = 'https://tiltup.app/help/';
/** A clip that opens and plays with nothing to see: its picture is in a format that can't be read here. */
export const NO_PICTURE = `${WHO} can’t show the picture in this video. Clips from an iPhone (HEVC) and from editing apps (ProRes) can do this. Save it as an MP4 (H.264) and open it again.`;
/** What helps when the video parts of the browser, or of Windows, are missing. */
export const ELSEWHERE = inDesktop
  ? 'Update Windows and restart it. The N editions of Windows also need Microsoft’s free Media Feature Pack.'
  : 'Open this page in Chrome or Edge on Windows or a Mac.';
