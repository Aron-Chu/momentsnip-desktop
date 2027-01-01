import { resampleToMono16k } from './audioEngine';
import { WHO } from './here';
import { CAPTION_MODEL_DOWNLOAD_FAILED } from './captionNews';
import type {
  CaptionWorkerRequest,
  CaptionWorkerResponse,
} from './captionWorker';
import {
  CaptionLine,
  CaptionWord,
  QuickEditorState,
  baseToOutputTime,
  getSortedFreezeEffects,
  regroupWordsToLines,
  segmentOutputDuration,
  segmentSourceOffset,
  totalOutputDuration,
} from './model';

export type AutoCaptionStatus =
  | { state: 'idle' }
  | { state: 'loading'; detail: string; progress?: number }
  | { state: 'transcribing'; detail: string; progress?: number }
  | { state: 'done'; lineCount: number }
  | { state: 'error'; message: string };

/**
 * Lays 16 kHz mono PCM along the current edited output timeline so Whisper
 * word timestamps align directly to edited output time. Speed ramps and freeze
 * frames go through the model's own mapping, the one preview and export use.
 */
function buildEditedMono16k(
  sourceAudio: AudioBuffer,
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
): Float32Array {
  const full16k = resampleToMono16k(sourceAudio);
  const freezes = getSortedFreezeEffects(state.effects, state.segments);
  const sampleRate = 16000;
  // Freeze frames and muted segments are never written, so they stay silent.
  const merged = new Float32Array(Math.max(1, Math.round(totalOutputDuration(state) * sampleRate)));

  let baseCursor = 0;
  for (const seg of state.segments) {
    const segDur = segmentOutputDuration(seg);
    if (!seg.muted) {
      const outLen = Math.round(segDur * sampleRate);
      for (let i = 0; i < outLen; i += 1) {
        const localOut = i / sampleRate;
        const outIdx = Math.round(baseToOutputTime(freezes, baseCursor + localOut) * sampleRate);
        const srcPos = (seg.sourceStart + segmentSourceOffset(seg, localOut)) * sampleRate;
        const idx0 = Math.floor(srcPos);
        if (outIdx >= merged.length || idx0 < 0 || idx0 >= full16k.length) continue;
        const idx1 = Math.min(full16k.length - 1, idx0 + 1);
        merged[outIdx] = full16k[idx0] + (full16k[idx1] - full16k[idx0]) * (srcPos - idx0);
      }
    }
    baseCursor += segDur;
  }
  return merged;
}

/** What the editor says when captions fail; the cause goes to the console. */
const CAPTIONS_FAILED =
  `${WHO} couldn’t make captions. Try again, add them by hand, or import an .srt or .vtt file.`;

class ModelDownloadFailed extends Error {}

/** One worker, one run. */
function transcribeInWorker(
  audio16k: Float32Array,
  onStatus: (status: AutoCaptionStatus) => void,
  signal?: AbortSignal,
): Promise<CaptionWord[]> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Captions cancelled.', 'AbortError'));
      return;
    }
    const worker = new Worker(new URL('./captionWorker.ts', import.meta.url), {
      type: 'module',
    });
    // A dropped run stops at once: the worker and the model it holds go with it.
    const onAbort = () => {
      worker.terminate();
      reject(new DOMException('Captions cancelled.', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const settle = () => signal?.removeEventListener('abort', onAbort);

    worker.addEventListener('message', (event: MessageEvent<CaptionWorkerResponse>) => {
      const msg = event.data;
      if (!msg) return;

      if (msg.type === 'status') {
        if (msg.status === 'loading') {
          onStatus({ state: 'loading', detail: msg.detail, progress: msg.progress });
        } else {
          onStatus({ state: 'transcribing', detail: msg.detail, progress: msg.progress });
        }
        return;
      }

      worker.terminate();
      settle();
      if (msg.type === 'result') resolve(msg.words);
      else if (msg.kind === 'download') reject(new ModelDownloadFailed(msg.message));
      else reject(new Error(msg.message));
    });

    worker.addEventListener('error', (err) => {
      worker.terminate();
      settle();
      reject(new Error(err.message || 'Auto-caption worker crashed.'));
    });

    const req: CaptionWorkerRequest = {
      type: 'transcribe',
      audio16k,
    };
    worker.postMessage(req, [audio16k.buffer]);
  });
}

export async function runBrowserAutoCaptions(
  sourceAudio: AudioBuffer,
  state: Pick<QuickEditorState, 'segments' | 'effects'>,
  onStatus: (status: AutoCaptionStatus) => void,
  signal?: AbortSignal,
): Promise<CaptionLine[]> {
  const audio16k = buildEditedMono16k(sourceAudio, state);
  let words: CaptionWord[];
  try {
    words = await transcribeInWorker(audio16k, onStatus, signal);
  } catch (err) {
    // A cancelled run is no failure: nothing to say, and the caller already moved on.
    if (signal?.aborted) throw err;
    console.error('Auto-captions failed.', err);
    const message = err instanceof ModelDownloadFailed ? CAPTION_MODEL_DOWNLOAD_FAILED : CAPTIONS_FAILED;
    onStatus({ state: 'error', message });
    throw new Error(message);
  }
  const lines = regroupWordsToLines(words);
  onStatus({ state: 'done', lineCount: lines.length });
  return lines;
}
