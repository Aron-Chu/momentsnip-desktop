/**
 * The built-in sample: an eight-second animation of a solar eclipse, with
 * a small camera inset at the bottom left. It ships with the editor, so opening
 * it needs no network and nothing of the visitor's. It has no sound.
 * Its starting edit lives in sampleEdit.ts.
 */
import { loadEditorSample } from '../../api/transport';
import sampleUrl from './sample/rally.mp4?url';

/** The name the sample goes by in the editor and in the files made from it. */
export const SAMPLE_FILE_NAME = 'Eclipse.mp4';

const sampleFiles = new WeakSet<File>();

/** Whether this file is the built-in sample, rather than one the visitor opened. */
export function isSampleFile(file: File | null | undefined): boolean {
  return Boolean(file && sampleFiles.has(file));
}

/** Loads the bundled sample as a File, so it is edited exactly as an opened file is. */
export async function createSampleClipFile(): Promise<File> {
  const response = await loadEditorSample(sampleUrl);
  if (!response.ok) throw new Error('The sample clip could not be loaded. Choose a clip of your own instead.');
  const blob = await response.blob();
  const file = new File([blob], SAMPLE_FILE_NAME, { type: 'video/mp4' });
  sampleFiles.add(file);
  return file;
}
