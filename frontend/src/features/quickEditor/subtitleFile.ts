import { readSrt, readVtt, totalOutputDuration, type CaptionLine, type QuickEditorState } from './model';

/** Hours of talk are a few hundred kilobytes. Past this it is another kind of file. */
export const MAX_SUBTITLE_BYTES = 5 * 1024 * 1024;

/** The words in the file, whichever way its program wrote them: Windows ones often don't use UTF-8. */
function decode(bytes: Uint8Array): string {
  const [a, b] = bytes;
  if (a === 0xff && b === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (a === 0xfe && b === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return new TextDecoder('windows-1252').decode(bytes); }
}

/** The captions in a file somebody chose and how many lines end before they start, or why there are none. */
export async function readSubtitles(file: File): Promise<{ lines: CaptionLine[]; backwards: number } | { problem: string }> {
  if (file.size > MAX_SUBTITLE_BYTES) return { problem: `“${file.name}” is too big for a subtitle file. Pick an .srt or .vtt file.` };
  let text: string;
  try { text = decode(new Uint8Array(await file.arrayBuffer())); } catch { return { problem: `“${file.name}” couldn’t be read. Pick it again.` }; }
  const read = /^\s*WEBVTT/i.test(text) ? readVtt(text) : readSrt(text);
  if (read.lines.length) return read;
  if (read.backwards) return { problem: `Every caption in “${file.name}” ends before it starts, so your captions weren’t changed.` };
  return { problem: 'That subtitle file has no captions this editor can read.' };
}

/** What is said once they are in. Lines past the end never show and backwards ones were left out, so both are counted out loud. */
export function subtitlesAdded(lines: readonly CaptionLine[], state: QuickEditorState, backwards = 0): string {
  const left = !backwards ? '' : backwards === 1 ? '. 1 ends before it starts, so it was left out' : `. ${backwards} end before they start, so they were left out`;
  const added = `${lines.length} ${lines.length === 1 ? 'caption' : 'captions'} added`;
  const end = totalOutputDuration(state);
  const late = lines.filter((l) => l.start >= end).length;
  if (!late) return added + left;
  if (late === lines.length) return `${added}, but ${late === 1 ? 'it comes' : 'they all come'} after the end of your video${left}`;
  return `${added}. ${late} ${late === 1 ? 'comes' : 'come'} after the end of your video${left}`;
}
