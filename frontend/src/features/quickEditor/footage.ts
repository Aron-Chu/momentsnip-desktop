/**
 * Whether the picture and the sound a video promises are really in the file.
 *
 * A download that stopped early keeps the length it was meant to have, so the
 * browser opens it as if it were whole: the last picture stands still and the
 * sound stops. Only bytes that are not there, or that won't decode, count as
 * missing. A short sound track, a still ending, uneven frames and a silent
 * track are all whole files.
 */
import type { EncodedPacket, Input, InputTrack, InputVideoTrack } from 'mediabunny';

export type MissingFootage = {
  /** How long the file says it is, in seconds. */
  stated: number;
  /** Where the picture stops, or null when all of it is there. */
  pictureEnd: number | null;
  /** Where the sound stops, or null when all of it is there or the file has none. */
  soundEnd: number | null;
  /** The clip can be made from 0 to here. 0: nothing to use. */
  usable: number;
};

/** Sound shorter than this is no sound: the picture is used without it. */
const SOME_SOUND = 0.5;
/** The most frames an H.264 or HEVC file holds back to put in order. */
const REORDER = 16;

/** The end of the last packet that is in the file, or 0 when there are none. */
async function packetsEnd(track: InputTrack): Promise<number> {
  const { EncodedPacketSink } = await import('mediabunny');
  const tail: { from: number; to: number }[] = [];
  let before = 0;
  for await (const packet of new EncodedPacketSink(track).packets(undefined, undefined, { metadataOnly: true })) {
    tail.push({ from: packet.timestamp, to: packet.timestamp + packet.duration });
    if (tail.length > REORDER) before = Math.max(before, tail.shift()!.to);
  }
  // A file cut off mid-group can hold a later frame without the ones shown before it.
  let end = before || (tail.length ? Math.min(...tail.map((p) => p.from)) : 0);
  for (const { from, to } of tail.sort((a, b) => a.from - b.from)) {
    if (from > end + (to - from) / 2 + 0.002) break;
    end = Math.max(end, to);
  }
  return Math.max(0, end);
}

/** A track's real end. `cut`: its last packet lies past the end of the file. */
export async function trackEnd(track: InputTrack): Promise<{ end: number; cut: boolean }> {
  const whole = await track.computeDurationOrNull();
  return whole === null ? { end: await packetsEnd(track), cut: true } : { end: whole, cut: false };
}

/** A WebM or MKV whose own size field runs past the end of the file. */
async function matroskaIsCut(file: Blob): Promise<boolean> {
  const head = new Uint8Array(await file.slice(0, 4096).arrayBuffer());
  const size = (at: number) => {
    const length = Math.clz32(head[at] ?? 0) - 23;
    if (length > 8 || at + length > head.length) return null;
    let value = head[at] & (0xff >> length);
    let unknown = value === 0xff >> length;
    for (let i = 1; i < length; i += 1) {
      value = value * 256 + head[at + i];
      unknown &&= head[at + i] === 0xff;
    }
    return { value, next: at + length, unknown };
  };
  if (head[0] !== 0x1a || head[1] !== 0x45 || head[2] !== 0xdf || head[3] !== 0xa3) return false;
  const header = size(4);
  if (!header) return false;
  const at = header.next + header.value;
  if (head[at] !== 0x18 || head[at + 1] !== 0x53 || head[at + 2] !== 0x80 || head[at + 3] !== 0x67) return false;
  const segment = size(at + 4);
  return segment !== null && !segment.unknown && segment.next + segment.value > file.size;
}

/** Whether one key picture decodes. */
async function decodes(track: InputVideoTrack, key: EncodedPacket): Promise<boolean> {
  const { VideoSampleSink } = await import('mediabunny');
  try {
    const sample = await new VideoSampleSink(track).getSample(key.timestamp);
    sample?.close();
    return sample !== null;
  } catch {
    return false;
  }
}

/**
 * Where the picture stops decoding, or null when its last key picture is good.
 * One picture is decoded for a good file; a bad one is searched by halves.
 */
async function undecodableFrom(track: InputVideoTrack, end: number): Promise<number | null> {
  if (!(await track.canDecode())) return null;
  const { EncodedPacketSink, VideoSampleSink } = await import('mediabunny');
  const sink = new EncodedPacketSink(track);
  const last = await sink.getKeyPacket(end - 0.001);
  if (!last || await decodes(track, last)) return null;
  const first = await sink.getFirstKeyPacket();
  if (!first || first.timestamp >= last.timestamp || !(await decodes(track, first))) return 0;
  let good = first;
  let bad = last;
  for (;;) {
    const middle = await sink.getKeyPacket((good.timestamp + bad.timestamp) / 2);
    let next = middle;
    if (!next || next.timestamp <= good.timestamp) next = await sink.getNextKeyPacket(good);
    if (!next || next.timestamp >= bad.timestamp) break;
    if (await decodes(track, next)) good = next;
    else bad = next;
  }
  let reached = good.timestamp;
  try {
    for await (const sample of new VideoSampleSink(track).samples(good.timestamp, bad.timestamp)) {
      reached = sample.timestamp + sample.duration;
      sample.close();
    }
  } catch {
    // The last picture before the damage is the end.
  }
  return Math.min(reached, bad.timestamp);
}

/**
 * How far the picture decodes from `from`, when it fails before `to`; null when it all decodes, or
 * when no picture came first to put a time on.
 * A decoder gives up some way ahead of the picture being drawn, so the place is found by decoding
 * that stretch again.
 */
export async function decodesUntil(track: InputVideoTrack, from: number, to: number): Promise<number | null> {
  const { VideoSampleSink } = await import('mediabunny');
  let reached: number | null = null;
  try {
    for await (const sample of new VideoSampleSink(track).samples(from, to)) {
      reached = sample.timestamp + sample.duration;
      sample.close();
    }
    return null;
  } catch {
    return reached;
  }
}

/** Why an export stopped on damaged footage. `made` is where that is in the clip, given when it differs. */
export function damagedCopy(source: number, made: number | null): string {
  const where = made === null ? clock(source) : `${clock(source)} of the original, ${clock(made)} into your clip`;
  return `The video is damaged at about ${where}, so the MP4 couldn’t be finished. Nothing was saved. Trim to a part before or after that point, or get the video again.`;
}

/** Why the preview stopped in an edit that is still open. */
export function damagedPreviewCopy(source: number): string {
  return `The video is damaged near ${clock(source)}, so the preview stopped there. Your edit is still here. Trim to a part before or after that point, or get the video again.`;
}

/** What `input` lacks, or null when it is whole. `decode` also tries its last key picture. */
export async function missingIn(
  input: Input, file: Blob, stated: number, decode = true,
): Promise<MissingFootage | null> {
  const video = await input.getPrimaryVideoTrack();
  if (!video) return null;
  const audio = await input.getPrimaryAudioTrack();
  const picture = await trackEnd(video);
  const sound = audio ? await trackEnd(audio) : null;
  // These files can be cut between two whole packets, which leaves no packet out of reach.
  const { MATROSKA, MP4, QTFF, WEBM } = await import('mediabunny');
  const format = await input.getFormat();
  const reach = Math.max(picture.end, sound?.end ?? 0);
  let short = false;
  if (reach < stated - 0.5) {
    if (format === MATROSKA || format === WEBM) short = await matroskaIsCut(file);
    // A fragmented MP4 has no length of its own per track.
    else if (format === MP4 || format === QTFF) short = (await video.getDurationFromMetadata()) === null;
  }
  let pictureEnd = picture.cut || short ? picture.end : null;
  const soundEnd = sound && (sound.cut || short) ? sound.end : null;
  if (decode) {
    const bad = await undecodableFrom(video, picture.end);
    if (bad !== null) pictureEnd = Math.min(bad, picture.end);
  }
  if (pictureEnd === null && soundEnd === null) return null;
  return { stated: Math.max(stated, reach), pictureEnd, soundEnd, usable: usablePart(pictureEnd ?? picture.end, soundEnd) };
}

/** How far a clip can run with both picture and sound; with next to no sound, how far the picture runs. */
export function usablePart(picture: number, soundEnd: number | null): number {
  const usable = Math.min(picture, soundEnd !== null && soundEnd >= SOME_SOUND ? soundEnd : Infinity);
  return usable > 0.1 ? usable : 0;
}

/** What an opened file lacks, or null when it is whole. Reads its index and one picture, not all of it. */
export async function findMissingFootage(
  file: Blob, stated: number, signal?: AbortSignal,
): Promise<MissingFootage | null> {
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
  if (signal?.aborted) return null;
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const dispose = () => input.dispose();
  signal?.addEventListener('abort', dispose, { once: true });
  try {
    return await missingIn(input, file, stated);
  } finally {
    signal?.removeEventListener('abort', dispose);
    dispose();
  }
}

const clock = (seconds: number) => {
  const tenths = Math.floor(seconds * 10 + 0.001);
  return `${Math.floor(tenths / 600)}:${String(Math.floor(tenths / 10) % 60).padStart(2, '0')}.${tenths % 10}`;
};

/** Where it stops, in plain words: "the picture stops at 0:11.9 and the sound at 0:12.0". */
export function whereItStops({ pictureEnd, soundEnd }: MissingFootage): string {
  const noSound = soundEnd !== null && soundEnd < SOME_SOUND;
  const parts = [
    ...(pictureEnd !== null ? [`the picture stops at ${clock(pictureEnd)}`] : []),
    ...(soundEnd !== null ? [noSound ? 'the sound is missing' : `the sound stops at ${clock(soundEnd)}`] : []),
  ];
  return parts.join(' and ');
}

/** Why an edit can't be made from what is in the file, or null when it stays inside it. */
export function missingFootageStop(missing: MissingFootage, segments: readonly { sourceEnd: number }[]): string | null {
  if (!segments.some((segment) => segment.sourceEnd > missing.usable + 0.05)) return null;
  return missing.usable
    ? `Part of this video is missing: ${whereItStops(missing)}. Trim the clip to end by ${clock(missing.usable)}, then make it again. Your edit is still here.`
    : 'None of this video’s picture is in the file. Download or export the video again.';
}

/** The question before a damaged video is edited. */
export function missingFootageCopy(missing: MissingFootage) {
  return {
    title: 'Part of this video is missing',
    body: `The file says it is ${clock(missing.stated)} long, but ${whereItStops(missing)}. The download or recording probably stopped early. Get the video again for all of it, or use the part that is here.`,
    cancelLabel: 'Choose another video',
    confirmLabel: missing.pictureEnd === null && missing.usable !== missing.soundEnd
      ? 'Use the picture without sound'
      : `Use the first ${clock(missing.usable)}`,
  };
}

/** What a finished MP4 holds, measured from the file. */
export type FinishedFile = {
  pictureEnd: number | null;
  soundEnd: number | null;
  /** The last picture that decodes; null when none near the end does. undefined: this browser can't decode it. */
  lastPicture?: number | null;
};

/** Why a finished file isn't the clip that was planned, or null when it is. */
export function finishedFileProblem(
  found: FinishedFile, plan: { duration: number; fps: number; sound: boolean },
): string | null {
  const frame = 1 / plan.fps;
  const of = `of ${clock(plan.duration)}`;
  if (found.pictureEnd === null) return 'it has no picture';
  if (found.pictureEnd < plan.duration - frame * 1.5) return `its picture stops at ${clock(found.pictureEnd)} ${of}`;
  if (found.lastPicture === null) return 'its last pictures can’t be played';
  if (found.lastPicture !== undefined && found.lastPicture < plan.duration - frame * 2.5) {
    return `its picture stands still from ${clock(found.lastPicture)} ${of}`;
  }
  if (plan.sound) {
    if (found.soundEnd === null) return 'it has no sound';
    if (found.soundEnd < plan.duration - 0.1) return `its sound stops at ${clock(found.soundEnd)} ${of}`;
  }
  return null;
}

/** Measures a finished MP4: where its tracks end, and whether its last pictures decode. */
export async function measureFinished(blob: Blob): Promise<FinishedFile> {
  const { ALL_FORMATS, BlobSource, Input, VideoSampleSink } = await import('mediabunny');
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(blob) });
  try {
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    const found: FinishedFile = {
      pictureEnd: video ? (await trackEnd(video)).end : null,
      soundEnd: audio ? (await trackEnd(audio)).end : null,
    };
    if (!video || !found.pictureEnd || !(await video.canDecode())) return found;
    let last: number | null = null;
    try {
      const sample = await new VideoSampleSink(video).getSample(found.pictureEnd);
      if (sample) last = sample.timestamp;
      sample?.close();
    } catch {
      // Nothing near the end decodes.
    }
    return { ...found, lastPicture: last };
  } finally {
    input.dispose();
  }
}

/** Return the measured MP4 end in microseconds, including the last audio packet. */
export async function checkFinished(blob: Blob, plan: { duration: number; fps: number; sound: boolean }): Promise<number> {
  let problem: string | null;
  try {
    const found = await measureFinished(blob);
    problem = finishedFileProblem(found, plan);
    const end = Math.round(Math.max(found.pictureEnd ?? 0, found.soundEnd ?? 0) * 1_000_000);
    if (!problem && Number.isSafeInteger(end) && end > 0) return end;
    problem ??= 'its length can’t be read';
  } catch {
    problem = 'it can’t be read back';
  }
  throw new Error(`The MP4 didn’t come out whole: ${problem}. It wasn’t saved, and your edit is still here. Make it again.`);
}
