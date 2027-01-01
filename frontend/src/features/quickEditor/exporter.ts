import type { EncodedAudioPacketSource, EncodedPacket, EncodedPacketSink } from 'mediabunny';
import { ELSEWHERE, inDesktop, NO_PICTURE, TAB, WHO } from './here';
import { mixedAudioFormat, renderMixedAudioBuffer } from './audioEngine';
import { createBlobOutput } from './blobOutput';
import { CANNOT_MAKE_MP4, canMakeMp4 } from './browserSupport';
import { missedFilters } from './canvasFilter';
import { checkFinished, damagedCopy, decodesUntil, findMissingFootage, missingFootageStop } from './footage';
import { pictured, sourceVideo } from './SourceVideo';
import { stickerPicture } from './stickerFile';
import { SourceAudio, SourceAudioUnreadable, soundOf } from './sourceAudio';
import { forgetLostFonts, loadCanvasFont, renderCompositeFrame } from './canvasRenderer';
import {
  QuickEditorState,
  StickerItem,
  getOutputDimensions,
  outputTimeToSourceTime,
  sourceTimeToOutputTimes,
  totalOutputDuration,
} from './model';

export type ExportProgress = {
  phase: 'preparing' | 'rendering_audio' | 'encoding_video' | 'muxing' | 'done';
  percent: number;
  frame: number;
  totalFrames: number;
};

/**
 * Make's six making lamps for an export on this device. Import is already done
 * once the file is open; Ready lights when the MP4 is in downloads. The page
 * shows lamps only, never the percentage.
 */
export function exportLampNumber(phase: ExportProgress['phase']): number {
  switch (phase) {
    case 'preparing':
      return 2;
    case 'rendering_audio':
      return 3;
    case 'encoding_video':
      return 4;
    case 'muxing':
      return 5;
    case 'done':
      return 6;
  }
}

export const EXPORT_LAMP_WORDS: Record<ExportProgress['phase'], string> = {
  preparing: 'Preparing the encoder',
  rendering_audio: 'Mixing the sound',
  encoding_video: 'Rendering frames',
  muxing: 'Packaging the MP4',
  done: 'Ready',
};

export type ExportMp4Options = {
  includeCaptions: boolean;
  /** A smaller file: the same picture size and length at a lower bitrate. */
  smaller?: boolean;
  /** Whether the page has caption fonts to pick from, for what it says when one didn't load. */
  canPickFont?: boolean;
  /** Decoded music bed; its settings live in state.audio.music. */
  musicBuffer?: AudioBuffer | null;
  /**
   * The creator chose, for this clip, to make it without the source's sound after
   * reading it failed. Without this, a failed read stops the export before anything
   * is encoded.
   */
  withoutSourceSound?: boolean;
  onProgress?: (progress: ExportProgress) => void;
  signal?: AbortSignal;
};

export type ExportMp4Result = {
  blob: Blob;
  mimeType: string;
  frameCount: number;
  /** Measured end of the longer track, independent of frame count and playback rate. */
  durationUs: number;
  elapsedMs: number;
  hasAudio: boolean;
};

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) {
    throw new DOMException('Export cancelled.', 'AbortError');
  }
}

/** One that can't be drawn stops the video: it is never left out without a word. */
async function preloadStickers(stickers: StickerItem[]): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>();
  await Promise.all(stickers.map(async ({ id, name, dataUrl }) => {
    const img = await stickerPicture(dataUrl);
    if (!img) throw new Error(`${WHO} can’t show the sticker “${name}”, so the video wasn’t made. Open the clip to choose another picture or remove it. Your edit is still here.`);
    map.set(id, img);
  }));
  return map;
}

async function createVideoSeekFallback(file: File): Promise<{
  video: HTMLVideoElement;
  width: number;
  height: number;
  seek: (timeSec: number, signal?: AbortSignal) => Promise<void>;
  dispose: () => void;
}> {
  const url = URL.createObjectURL(file);
  const [video, remove] = sourceVideo();
  video.src = url;
  const dispose = () => {
    remove();
    URL.revokeObjectURL(url);
  };

  await new Promise<void>((resolve, reject) => {
    const onLoaded = () => {
      cleanup();
      resolve();
    };
    const onErr = () => {
      cleanup();
      dispose();
      reject(new Error('Failed to decode source video in fallback element.'));
    };
    const cleanup = () => {
      video.removeEventListener('loadeddata', onLoaded);
      video.removeEventListener('error', onErr);
    };
    video.addEventListener('loadeddata', onLoaded);
    video.addEventListener('error', onErr);
  });
  await pictured(video);
  if (!video.videoWidth) {
    dispose();
    throw new Error(`${NO_PICTURE} Your edit is still here.`);
  }

  const seek = (timeSec: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const clamped = Math.max(0, Math.min(video.duration || 0, timeSec));
      if (Math.abs(video.currentTime - clamped) < 0.003) {
        resolve();
        return;
      }
      // A media error never fires seeked, and Cancel must not wait on a seek that will not end.
      const settle = (err?: Error) => {
        video.removeEventListener('seeked', onSeeked);
        video.removeEventListener('error', onError);
        signal?.removeEventListener('abort', onAbort);
        if (err) reject(err);
        else resolve();
      };
      const onSeeked = () => settle();
      const onError = () =>
        settle(new Error('The browser stopped reading the source video partway through. Try an MP4 (H.264) clip.'));
      const onAbort = () => settle(new DOMException('Export cancelled.', 'AbortError'));
      video.addEventListener('seeked', onSeeked);
      video.addEventListener('error', onError);
      signal?.addEventListener('abort', onAbort);
      video.currentTime = clamped;
    });

  return {
    video,
    width: Math.max(2, video.videoWidth),
    height: Math.max(2, video.videoHeight),
    seek,
    dispose,
  };
}

/** AAC rates browsers' encoders take, tried after the source's own: the mix resamples to one of them. */
const AAC_FALLBACK_RATES = [48000, 44100];

const PICTURE_LOST =
  'Part of this video’s picture couldn’t be read, so the MP4 wasn’t made. Your edit is still here. Trim that part out, or open another copy of the video.';

const LOOK_LOST =
  `${WHO} lost the blur and color partway, so the MP4 wasn’t made. Your edit is still here. Make it again, and keep this ${TAB} open while it works.`;

const STOPPED_BY_BROWSER =
  `${inDesktop ? 'Tiltup' : 'The browser'} stopped before the MP4 was finished. Nothing was saved, and your edit is still here. Close other heavy ${inDesktop ? 'apps' : 'tabs'}, then make it again.`;

/** Why an export failed, in our own words: the browser's are for the console. */
export function exportProblem(err: unknown): string {
  if (err instanceof SourceAudioUnreadable || (err instanceof Error && err.constructor === Error)) return err.message;
  console.warn('Make MP4 stopped:', err);
  return STOPPED_BY_BROWSER;
}

export const CANNOT_ENCODE_SOUND =
  `${WHO} can’t put sound in this MP4. ${ELSEWHERE}`;

/** The same limit before a clip is open, when nobody has put work into this browser yet. */
export const CANNOT_SAVE_SOUND =
  inDesktop
  ? `${WHO} can’t save a clip that has sound. ${ELSEWHERE}`
  : 'This browser can’t save a clip that has sound. Edits stay in the browser you make them in, so start in Chrome or Edge on Windows or a Mac.';

/** Probe the same mix and fallback rates in the editor and at export. */
export async function aacRate(channels: number, sourceRate: number, level: 'high' | 'medium') {
  const { canEncodeAudio, Quality } = await import('mediabunny');
  for (const sampleRate of new Set([sourceRate, ...AAC_FALLBACK_RATES])) {
    if (await canEncodeAudio('aac', { numberOfChannels: channels, sampleRate, quality: new Quality(level) })) {
      return sampleRate;
    }
  }
  return undefined;
}

/** Whether the first pictures all start on a whole millisecond, as rounded times do. */
async function timesAreRounded(pictures: EncodedPacketSink): Promise<boolean> {
  let packet = await pictures.getFirstPacket({ metadataOnly: true });
  for (let i = 0; packet && i < 8; i += 1) {
    const ms = packet.timestamp * 1000;
    if (Math.abs(ms - Math.round(ms)) > 0.01) return false;
    packet = await pictures.getNextPacket(packet, { metadataOnly: true });
  }
  return true;
}

/**
 * One unbroken mix makes packets that follow each other exactly. Safari's encoder starts its count again with every
 * few seconds of sound it is given, which leaves small gaps, and those make the MP4 run its clock too fast from there on.
 */
export function inARow(): (packet: EncodedPacket) => EncodedPacket {
  let due: number | null = null;
  return (packet) => {
    const timed = due === null || packet.timestamp === due || !packet.duration ? packet : packet.clone({ timestamp: due });
    due = timed.timestamp + timed.duration;
    return timed;
  };
}

/**
 * The browser fills the last AAC packet with silence. Keep all its encoded samples, but
 * tell the MP4 player exactly how much of that packet belongs to the edit. The encoder
 * writes to a discard target so we can pass the packets straight to the real muxer
 * without encoding twice, buffering the movie or changing the picture or the last cue.
 */
async function addTimedAudio(
  target: EncodedAudioPacketSource, mix: AudioBuffer, end: number, level: 'high' | 'medium', signal?: AbortSignal,
) {
  const { AudioBufferSource, Mp4OutputFormat, NullTarget, Output, Quality } = await import('mediabunny');
  const encoder = new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new NullTarget() });
  let writes = Promise.resolve();
  let failed: unknown;
  const follow = inARow();
  const source = new AudioBufferSource({
    codec: 'aac',
    quality: new Quality(level),
    onEncodedPacket(encoded, meta) {
      const packet = follow(encoded);
      const remaining = end - packet.timestamp;
      if (remaining <= 0 || failed || signal?.aborted) return;
      const timed = packet.duration > remaining ? packet.clone({ duration: remaining }) : packet;
      writes = writes.then(async () => {
        if (!failed && !signal?.aborted) await target.add(timed, meta);
      }).catch((error) => { failed = error; });
    },
  });
  encoder.addAudioTrack(source);
  try {
    await encoder.start();
    await source.add(mix);
    await encoder.finalize();
    await writes;
    throwIfAborted(signal);
    if (failed) throw failed;
  } catch (error) {
    await encoder.cancel().catch(() => {});
    await writes;
    throw error;
  }
}

export async function exportEditedMp4(
  sourceFile: File,
  sourceAudio: SourceAudio,
  state: QuickEditorState,
  options: ExportMp4Options,
): Promise<ExportMp4Result> {
  const startedAt = performance.now();
  throwIfAborted(options.signal);
  // Only a file with no sound track goes out silent unasked; a failed read waits for the creator.
  if (sourceAudio.kind === 'failed' && !options.withoutSourceSound) {
    throw new SourceAudioUnreadable(sourceAudio);
  }
  if (sourceAudio.kind === 'cancelled') {
    throw new DOMException('The clip was replaced before its sound was read.', 'AbortError');
  }
  const sound = soundOf(sourceAudio);
  // A clip that runs past the footage in the file would hold its last picture and go quiet.
  const missing = await findMissingFootage(sourceFile, state.sourceDuration, options.signal).catch(() => null);
  throwIfAborted(options.signal);
  const past = missing && missingFootageStop(missing, state.segments);
  if (past) throw new Error(past);

  const {
    ALL_FORMATS,
    EncodedAudioPacketSource,
    BlobSource,
    CanvasSink,
    CanvasSource,
    EncodedPacketSink,
    Input,
    Mp4OutputFormat,
    Output,
    Quality,
    StreamTarget,
    canEncodeVideo,
  } = await import('mediabunny');

  if (!(await canMakeMp4())) {
    throw new Error(CANNOT_MAKE_MP4);
  }

  // The chat burst is made-up demo chat: preview only, never in an MP4 someone could post.
  const shown: QuickEditorState = { ...state, chatBurstAt: null };
  const renderState: QuickEditorState = options.includeCaptions
    ? shown
    : {
        ...shown,
        captions: {
          ...shown.captions,
          enabled: false,
        },
      };

  // A font that didn't load would be another one in the file, so the save stops and says so.
  forgetLostFonts();
  const { problem } = await loadCanvasFont(renderState, options.canPickFont);
  throwIfAborted(options.signal);
  if (problem) throw new Error(`${problem} Your edit is still here.`);

  const { width, height } = getOutputDimensions(renderState.aspect);
  const fps = renderState.fps;
  const durationSeconds = Math.max(0.1, totalOutputDuration(renderState));
  const totalFrames = Math.max(1, Math.ceil(durationSeconds * fps));

  options.onProgress?.({
    phase: 'preparing',
    percent: 2,
    frame: 0,
    totalFrames,
  });

  // A smaller file asks mediabunny for its 'medium' level instead of 'high': same size and frame rate, fewer bits.
  const level = options.smaller ? 'medium' : 'high';

  // The encoder is asked about this export's own size, frame rate and level, before anything is rendered.
  const videoSupported = await canEncodeVideo('avc', { width, height, frameRate: fps, quality: new Quality(level) });
  if (!videoSupported) {
    throw new Error(
      `${WHO} can’t make an MP4 at ${width}×${height}, ${fps} frames a second. ${fps === 60 ? 'Choose 30 frames a second, or try' : 'Try'} another output shape${inDesktop ? '.' : ', or open this page in Chrome or Edge on Windows or a Mac.'}`,
    );
  }

  // Likewise the sound: the mix's own rate and channels, or a rate the encoder takes, which the mix resamples to.
  const audioFormat = mixedAudioFormat(sound, renderState, options.musicBuffer);
  let mixRate: number | undefined;
  if (audioFormat) {
    mixRate = await aacRate(audioFormat.numberOfChannels, audioFormat.sampleRate, level);
    if (mixRate === undefined) throw new Error(CANNOT_ENCODE_SOUND);
  }

  const stickersMap = await preloadStickers(renderState.stickers);
  throwIfAborted(options.signal);

  options.onProgress?.({
    phase: 'rendering_audio',
    percent: 8,
    frame: 0,
    totalFrames,
  });

  let mixedAudio = audioFormat ? await renderMixedAudioBuffer(sound, renderState, options.musicBuffer, mixRate) : null;
  throwIfAborted(options.signal);

  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) {
    throw new Error('Could not acquire 2D canvas context for MP4 export.');
  }

  // The MP4 goes out in 4 MiB pieces into Blobs, never whole in page memory. Its index still
  // leads the file ('reserve'): room for it is kept at the start, sized by the packet counts.
  const collected = createBlobOutput();
  const target = new StreamTarget(collected.writable, { chunked: true, chunkSize: 4 * 1024 * 1024 });
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: 'reserve' }),
    target,
  });

  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    quality: new Quality(level),
  });
  // One packet per frame.
  output.addVideoTrack(videoSource, { maximumPacketCount: totalFrames + 8 });

  let audioSource: InstanceType<typeof EncodedAudioPacketSource> | null = null;
  if (mixedAudio) {
    audioSource = new EncodedAudioPacketSource('aac');
    // AAC packs 1024 samples a packet; counting one per 10 ms, as mediabunny advises, leaves room to spare.
    output.addAudioTrack(audioSource, { maximumPacketCount: Math.ceil(mixedAudio.duration * 100) + 64 });
  }

  await output.start();

  const input = new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(sourceFile),
  });

  let fallbackDecoder: Awaited<ReturnType<typeof createVideoSeekFallback>> | null = null;
  let frames: ReturnType<InstanceType<typeof CanvasSink>['canvasesAtTimestamps']> | undefined;

  try {
    // MP4 interleaving waits for both tracks. Feed the much smaller AAC track
    // first so the muxer can stream video as it arrives instead of retaining
    // every encoded frame until the end. Release the PCM mix before decoding.
    if (audioSource && mixedAudio) {
      await addTimedAudio(audioSource, mixedAudio, durationSeconds, level, options.signal);
      audioSource.close();
      mixedAudio = null;
      throwIfAborted(options.signal);
    }
    const videoTrack = await input.getPrimaryVideoTrack();
    // Some files start their picture a frame or two late; the player shows the first one until then.
    const firstPicture = videoTrack ? await videoTrack.getFirstTimestamp() : 0;
    // Matroska, WebM and files copied from them round each picture's time to 1 ms, so a picture can
    // start just after the moment it is due. Ask that much later, but never for one that starts at
    // the end of its segment: that is on the far side of a cut.
    const tick = videoTrack && (await timesAreRounded(new EncodedPacketSink(videoTrack))) ? 0.001 : 0;
    const pictureTime = ({ sourceTime, segment }: ReturnType<typeof outputTimeToSourceTime>) =>
      Math.max(firstPicture, sourceTime, Math.min(sourceTime + tick, (segment?.sourceEnd ?? Infinity) - tick));
    // One bounded decoder pipeline for the edit, including repeats, speed changes
    // and cuts. A fresh getCanvas seek per output frame re-decodes the GOP.
    function* timestamps() {
      for (let i = 0; i < totalFrames; i++) {
        if (options.signal?.aborted) return;
        yield pictureTime(outputTimeToSourceTime(renderState, i / fps));
      }
    }
    let srcWidth = 1280;
    let srcHeight = 720;

    if (videoTrack && (await videoTrack.canDecode())) {
      // Export consumes each decoded frame before asking for the next one. A
      // single reusable canvas keeps WebView2 from retaining a second full
      // decoded frame while the encoder is already holding its own surfaces.
      // This is safe because renderCompositeFrame completes before next().
      frames = new CanvasSink(videoTrack, { poolSize: 1 }).canvasesAtTimestamps(timestamps());
      srcWidth = Math.max(2, videoTrack.displayWidth || videoTrack.codedWidth || 1280);
      srcHeight = Math.max(2, videoTrack.displayHeight || videoTrack.codedHeight || 720);
    } else {
      fallbackDecoder = await createVideoSeekFallback(sourceFile);
      srcWidth = fallbackDecoder.width;
      srcHeight = fallbackDecoder.height;
    }

    let lastSourceTime = -1;
    let lastDecodedCanvas: CanvasImageSource | null = null;
    // A picture held far past its own length is a still, or the decoder lost what came next.
    const index = frames && videoTrack ? new EncodedPacketSink(videoTrack) : null;
    let heldCheckedTo = -Infinity;
    let heldPicture = -Infinity;
    /** The picture stopped coming at `frame`: says where the footage is damaged, if decoding it again finds that. */
    const pictureProblem = async (frame: number): Promise<Error> => {
      const at = outputTimeToSourceTime(renderState, frame / fps);
      const next = renderState.segments[at.segmentIndex + 1];
      const stretches = [
        ...(at.segment ? [[Math.max(at.segment.sourceStart, at.sourceTime - 1), at.segment.sourceEnd]] : []),
        ...(next ? [[next.sourceStart, next.sourceEnd]] : []),
      ];
      for (const [from, to] of stretches) {
        const source = videoTrack && (await decodesUntil(videoTrack, from, Math.min(to, from + 10)));
        throwIfAborted(options.signal);
        if (typeof source !== 'number') continue;
        const [made] = sourceTimeToOutputTimes(renderState, source);
        return new Error(damagedCopy(source, made === undefined || Math.abs(made - source) < 0.1 ? null : made));
      }
      return new Error(PICTURE_LOST);
    };

    for (let frameIdx = 0; frameIdx < totalFrames; frameIdx += 1) {
      throwIfAborted(options.signal);

      const outputTime = frameIdx / fps;
      const frameDur = Math.min(1 / fps, Math.max(0.001, durationSeconds - outputTime));
      const mapping = outputTimeToSourceTime(renderState, outputTime);

      let sourceFrame: CanvasImageSource | null = null;
      if (frames) {
        const next = await frames.next().catch(async (err: unknown) => {
          throwIfAborted(options.signal);
          console.warn('Make MP4: the picture stopped decoding.', err);
          throw await pictureProblem(frameIdx);
        });
        throwIfAborted(options.signal);
        if (!next.done && next.value) {
          sourceFrame = next.value.canvas;
          lastDecodedCanvas = sourceFrame;
          const { timestamp, duration } = next.value;
          if (timestamp !== heldPicture) heldCheckedTo = timestamp + duration + 0.25;
          heldPicture = timestamp;
          if (mapping.sourceTime > heldCheckedTo) {
            heldCheckedTo = mapping.sourceTime + 0.25;
            const due = await index?.getPacket(mapping.sourceTime, { metadataOnly: true });
            if (!due || due.timestamp > timestamp + 0.002) throw await pictureProblem(frameIdx);
          }
        } else {
          throw await pictureProblem(frameIdx);
        }
      } else if (mapping.isFrozen && Math.abs(mapping.sourceTime - lastSourceTime) < 0.002) {
        sourceFrame = lastDecodedCanvas;
      }

      if (!sourceFrame && fallbackDecoder) {
        await fallbackDecoder.seek(pictureTime(mapping), options.signal);
        sourceFrame = fallbackDecoder.video;
        lastSourceTime = mapping.sourceTime;
        lastDecodedCanvas = fallbackDecoder.video;
      }

      if (!sourceFrame) throw new Error(PICTURE_LOST);
      const missed = missedFilters();
      renderCompositeFrame(ctx, sourceFrame, srcWidth, srcHeight, renderState, outputTime, {
        showGuides: false,
        stickersMap,
      });
      if (missedFilters() !== missed) throw new Error(LOOK_LOST);

      await videoSource.add(outputTime, frameDur);

      if (frameIdx % 4 === 0 || frameIdx === totalFrames - 1) {
        const pct = 10 + Math.round(((frameIdx + 1) / totalFrames) * 82);
        options.onProgress?.({
          phase: 'encoding_video',
          percent: Math.min(92, pct),
          frame: frameIdx + 1,
          totalFrames,
        });
      }
    }

    videoSource.close();

    throwIfAborted(options.signal);

    options.onProgress?.({
      phase: 'muxing',
      percent: 97,
      frame: totalFrames,
      totalFrames,
    });
    await output.finalize();
  } catch (err) {
    // Release the encoders and what was written; a failed cancel must not hide the reason the export stopped.
    await output.cancel().catch(() => {});
    collected.clear();
    throw err;
  } finally {
    // No encoder reads this surface after finalize or cancel. Release its
    // backing pixels now, including between jobs in a batch export.
    canvas.width = canvas.height = 0;
    await frames?.return(undefined).catch(() => {});
    fallbackDecoder?.dispose();
    const disposable = input as unknown as { dispose?: () => void };
    if (typeof disposable.dispose === 'function') {
      disposable.dispose();
    }
  }

  // A cancel during finalize still reports a cancel; finalize released the encoders.
  if (options.signal?.aborted) collected.clear();
  throwIfAborted(options.signal);
  if (collected.size() === 0) {
    throw new Error('MP4 export produced an empty output buffer.');
  }
  // Ready is said only of a file that has been read back.
  const blob = collected.toBlob('video/mp4');
  let durationUs: number;
  try {
    durationUs = await checkFinished(blob, { duration: durationSeconds, fps, sound: Boolean(audioSource) });
    throwIfAborted(options.signal);
  } catch (err) {
    collected.clear();
    throw err;
  }

  options.onProgress?.({
    phase: 'done',
    percent: 100,
    frame: totalFrames,
    totalFrames,
  });

  return {
    blob,
    mimeType: 'video/mp4',
    frameCount: totalFrames,
    durationUs,
    elapsedMs: Math.round(performance.now() - startedAt),
    hasAudio: Boolean(audioSource),
  };
}
