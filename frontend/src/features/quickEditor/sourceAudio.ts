/**
 * Reading a file's sound, with four outcomes that never stand in for each other:
 * the file has no sound track, its sound was read, reading it failed, or the
 * read was cancelled. Only 'none' may make a silent export without asking.
 *
 * The sound is read in pieces through the file's own container, never as one
 * whole-file ArrayBuffer, so a long recording costs its decoded samples and no
 * more. When the container or codec can't be read that way, the browser's own
 * whole-file decoder is tried, and its failure is reported, not hidden.
 */
import { trackEnd } from './footage.js';
import { inDesktop, WHO } from './here.js';

export type SourceAudioFailure = 'unreadable' | 'too-large';

export type SourceAudio =
  | { kind: 'sound'; buffer: AudioBuffer; trackInfo?: string }
  | { kind: 'none' }
  | { kind: 'failed'; reason: SourceAudioFailure; detail: string }
  | { kind: 'cancelled' };

/** The parts of an AudioBuffer this module reads and writes, so tests can pass plain arrays. */
export type PcmBuffer = {
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly length: number;
  getChannelData(channel: number): Float32Array;
};

export type DecodedPiece = { timestamp: number; buffer: PcmBuffer };

export type OpenedAudio = {
  tracks?: { count: number; selected: number };
  /** null: the container was read and holds no sound track. */
  track: {
    canDecode(): Promise<boolean>;
    /** End of the last sound packet, in seconds. */
    computeDuration(): Promise<number>;
    pieces(): AsyncIterable<DecodedPiece>;
  } | null;
  dispose(): void;
};

export type ReadSourceAudioDeps = {
  /** Opens the container. Throws when the container can't be read. */
  open(file: Blob): Promise<OpenedAudio>;
  /** Allocates the whole decoded sound. Throws when the browser can't hold it. */
  createBuffer(length: number, numberOfChannels: number, sampleRate: number): PcmBuffer;
  /** The browser's whole-file decoder, for containers or codecs the piecewise path can't read. */
  decodeWholeFile(file: Blob): Promise<PcmBuffer>;
};

function cancelled(signal?: AbortSignal): boolean {
  return signal?.aborted === true;
}

function errorText(err: unknown): string {
  if (err instanceof Error) return `${err.name}: ${err.message}`;
  return String(err);
}

/** The size at which Chromium won't read a file whole. */
const WHOLE_FILE_LIMIT = 2 ** 31 - 1;

/**
 * A failed allocation, or a file too big for the browser to read whole (Chromium
 * refuses at 2 GiB with NotReadableError): the browser ran out of room, not of codecs.
 * A smaller file gets the same NotReadableError when it was changed or moved after it was opened.
 */
function isSizeError(err: unknown, size: number): boolean {
  const name = typeof err === 'object' && err !== null ? String((err as { name?: unknown }).name) : '';
  return name === 'RangeError' || (name === 'NotReadableError' && size >= WHOLE_FILE_LIMIT) || name === 'QuotaExceededError';
}

function failure(err: unknown, size: number, reason?: SourceAudioFailure): SourceAudio {
  return { kind: 'failed', reason: reason ?? (isSizeError(err, size) ? 'too-large' : 'unreadable'), detail: errorText(err) };
}

/** Copies one decoded piece into place; samples before 0 s or past the end are dropped. */
function place(target: PcmBuffer, piece: DecodedPiece): void {
  const src = piece.buffer;
  if (src.length === 0) return;
  // A piece decoded at another rate (it shouldn't happen) is placed by its own clock.
  const start = Math.round(piece.timestamp * target.sampleRate);
  const skip = start < 0 ? -start : 0;
  const offset = Math.max(0, start);
  const count = Math.min(src.length - skip, target.length - offset);
  if (count <= 0) return;
  for (let c = 0; c < target.numberOfChannels; c += 1) {
    const from = src.getChannelData(Math.min(c, src.numberOfChannels - 1));
    target.getChannelData(c).set(from.subarray(skip, skip + count), offset);
  }
}

/**
 * Reads the sound of `file`. Never throws: every outcome is in the result.
 * The decoded buffer is allocated once, from the first piece's rate and channels
 * and the track's duration, then filled piece by piece.
 */
export async function readSourceAudio(
  file: Blob,
  deps: ReadSourceAudioDeps,
  signal?: AbortSignal,
): Promise<SourceAudio> {
  if (cancelled(signal)) return { kind: 'cancelled' };

  let opened: OpenedAudio | null = null;
  try {
    opened = await deps.open(file);
  } catch {
    // The container isn't one the piecewise path reads; the browser's decoder may still know it.
    opened = null;
  }

  try {
    if (cancelled(signal)) return { kind: 'cancelled' };
    if (opened && opened.track === null) return { kind: 'none' };

    const track = opened?.track ?? null;
    if (!track || !(await track.canDecode())) {
      if (cancelled(signal)) return { kind: 'cancelled' };
      try {
        const whole = await deps.decodeWholeFile(file);
        if (cancelled(signal)) return { kind: 'cancelled' };
        if (opened?.tracks && opened.tracks.count > 1) {
          return { kind: 'sound', buffer: whole as AudioBuffer, trackInfo: 'Multiple tracks. Check the sound in the preview. This browser chose the track.' };
        }
        return { kind: 'sound', buffer: whole as AudioBuffer };
      } catch (err) {
        if (cancelled(signal)) return { kind: 'cancelled' };
        return failure(err, file.size);
      }
    }

    const duration = await track.computeDuration();
    if (cancelled(signal)) return { kind: 'cancelled' };
    let target: PcmBuffer | null = null;
    for await (const piece of track.pieces()) {
      if (cancelled(signal)) return { kind: 'cancelled' };
      if (!target) {
        const rate = piece.buffer.sampleRate;
        const end = Math.max(duration, piece.timestamp + piece.buffer.length / rate);
        try {
          target = deps.createBuffer(Math.max(1, Math.ceil(end * rate)), piece.buffer.numberOfChannels, rate);
        } catch (err) {
          // Whatever the browser calls it, a buffer it won't allocate is one too big to hold.
          return failure(err, file.size, 'too-large');
        }
      }
      place(target, piece);
    }
    if (cancelled(signal)) return { kind: 'cancelled' };
    // A sound track with no packets has nothing to play.
    if (!target) return { kind: 'none' };
    const tracks = opened?.tracks;
    if (tracks && tracks.count > 1) {
      const trackInfo = tracks.selected > 0
        ? 'Using audio track ' + tracks.selected + ' of ' + tracks.count + '. Other tracks are left out.'
        : 'Using the primary audio track. Other tracks are left out.';
      return { kind: 'sound', buffer: target as AudioBuffer, trackInfo };
    }
    return { kind: 'sound', buffer: target as AudioBuffer };
  } catch (err) {
    if (cancelled(signal)) return { kind: 'cancelled' };
    return failure(err, file.size);
  } finally {
    opened?.dispose();
  }
}

/** The browser's own readers: Mediabunny for the container and WebCodecs for the codec. */
export function browserAudioDeps(): ReadSourceAudioDeps {
  return {
    async open(file) {
      const { ALL_FORMATS, AudioBufferSink, BlobSource, Input } = await import('mediabunny');
      const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
      try {
        const track = await input.getPrimaryAudioTrack();
        const tracks = await input.getAudioTracks();
        return {
          tracks: { count: tracks.length, selected: tracks.findIndex((t) => t.id === track?.id) + 1 },
          track: track
            ? {
                canDecode: () => track.canDecode(),
                // A file cut short says 0 here, which would leave room for its first piece only.
                computeDuration: async () => (await trackEnd(track)).end,
                async *pieces() {
                  for await (const wrapped of new AudioBufferSink(track).buffers()) {
                    yield { timestamp: wrapped.timestamp, buffer: wrapped.buffer };
                  }
                },
              }
            : null,
          dispose: () => input.dispose(),
        };
      } catch (err) {
        input.dispose();
        throw err;
      }
    },
    createBuffer: (length, numberOfChannels, sampleRate) =>
      new AudioBuffer({ length, numberOfChannels, sampleRate }),
    async decodeWholeFile(file) {
      if (typeof AudioContext === 'undefined') throw new Error('This browser has no Web Audio decoder.');
      const ctx = new AudioContext();
      try {
        return await ctx.decodeAudioData(await file.arrayBuffer());
      } finally {
        await ctx.close().catch(() => {});
      }
    },
  };
}

/** The decoded sound, or null for every other outcome: for analysis, which has nothing to read without it. */
export function soundOf(result: SourceAudio | null | undefined): AudioBuffer | null {
  return result?.kind === 'sound' ? result.buffer : null;
}

/** Plain words for a failed read, for the notice and the question before a silent export. */
export function sourceAudioProblem(result: SourceAudio): string | null {
  if (result.kind !== 'failed') return null;
  return result.reason === 'too-large'
    ? `This video’s sound is too long for ${inDesktop ? 'Tiltup' : 'this browser'} to hold, so it wasn’t read.`
    : `${WHO} couldn’t read this video’s sound.`;
}

/** Thrown by the exporter when the sound failed to read and silence wasn't chosen. Nothing was encoded. */
export class SourceAudioUnreadable extends Error {
  constructor(readonly result: Extract<SourceAudio, { kind: 'failed' }>) {
    super(sourceAudioProblem(result) ?? 'This video’s sound couldn’t be read.');
    this.name = 'SourceAudioUnreadable';
  }
}
