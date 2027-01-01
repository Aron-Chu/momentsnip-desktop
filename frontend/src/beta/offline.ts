// These modules would otherwise include the unapproved sample or a model download.
export default '';
export function isSampleFile() { return false; }
export const exampleId = '';
export const exampleStill = '';
export async function loadExample(): Promise<never> {
  throw new Error('Open a local video in Desktop.');
}
export async function createSampleClipFile(): Promise<never> {
  throw new Error('Choose a clip on this device.');
}
export async function runBrowserAutoCaptions(): Promise<never> {
  throw new Error('Use manual captions or import subtitles in this local build.');
}
