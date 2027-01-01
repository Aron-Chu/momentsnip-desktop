/// <reference lib="webworker" />

// ONNX Runtime's WebAssembly file, copied out of node_modules into this app's build by Vite.
// It resolves to the onnxruntime-web that @huggingface/transformers installs, so versions match.
import ortWasmUrl from 'onnxruntime-web/ort-wasm-simd-threaded.wasm?url';
import type { CaptionWord } from './model';
import { SPEECH_MODEL } from './speechModel';
import { speechPieces, wordsHeard, type HeardWord } from './speechPieces';

export type CaptionWorkerRequest = {
  type: 'transcribe';
  audio16k: Float32Array;
};

export type CaptionWorkerResponse =
  | {
      type: 'status';
      status: 'loading' | 'transcribing';
      detail: string;
      progress?: number;
    }
  | {
      type: 'result';
      words: CaptionWord[];
    }
  | {
      type: 'error';
      message: string;
      /** The speech model never arrived: a failed download, not a failed browser. */
      kind?: 'download';
    };

type AsrOutput = {
  chunks?: HeardWord[];
};

type ProgressPayload = {
  status?: string;
  progress?: number;
  file?: string;
};

type AsrPipeline = (
  audio: Float32Array,
  options: Record<string, unknown>,
) => Promise<AsrOutput>;

/**
 * Why this model (speechModel.ts) and not the plain export of the same one.
 * Word timestamps need a decoder that outputs its cross-attentions. This `_timestamped` export's q8
 * decoder has cross_attentions.0-5; the plain onnx-community/whisper-tiny.en, tried first, has none, so
 * every run there threw "Model outputs must contain cross attentions to extract timestamps".
 * The commit is the `sha` that https://huggingface.co/api/models/onnx-community/whisper-base.en_timestamped
 * reported on 2026-12-25: the head of `main`, whose last commit (2025-03-05) uploaded fp16 and q4f16
 * weights only. The q8 files it loads (onnx/encoder_model_quantized.onnx, onnx/decoder_model_merged_quantized.onnx)
 * date from 2024-07-02.
 * The commit also goes into the download path: in transformers.js 4.3.2, pipeline() sizes the files for
 * its progress callback without passing `revision`, so those requests would otherwise still ask `main`.
 */
const { id: MODEL_ID, revision: MODEL_REVISION } = SPEECH_MODEL;
const MODEL_PATH_TEMPLATE = `{model}/resolve/${MODEL_REVISION}/`;

/**
 * On import, transformers.js points ONNX Runtime at cdn.jsdelivr.net. Load it from this app instead.
 * vite.hosting.ts swaps in the plain build, which carries its own .mjs, so it needs only the .wasm;
 * with no .mjs path, transformers.js also skips re-importing the .mjs from a blob: URL.
 */
function serveOrtFromOwnBuild(wasm: { wasmPaths?: string | { mjs?: unknown; wasm?: unknown } } | undefined): void {
  if (!wasm) throw new Error('ONNX Runtime has no WebAssembly settings; refusing to load it from a CDN.');
  wasm.wasmPaths = { wasm: ortWasmUrl };
}

let envConfigured = false;
let cachedPipeline: AsrPipeline | null = null;
/** True while the model's files are being fetched and loaded. */
let loadingModel = false;

/**
 * A fetch that never reached the model files, in the words browsers and
 * transformers.js 4.3.2 use: offline, blocked, or the host answering with an error.
 */
const DOWNLOAD_FAILURE =
  /failed to fetch|networkerror|network error|load failed|could not locate file|(?:unauthorized|forbidden) access to file|error occurred while trying to load file|server error|error \(\d{3}\) occurred|err_(?:internet_disconnected|name_not_resolved|connection)/i;

export function isModelDownloadFailure(err: unknown): boolean {
  const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
  return DOWNLOAD_FAILURE.test(message);
}

type Logits = { data: Float32Array };

type Transformers = {
  LogitsProcessor: new () => object;
  LogitsProcessorList: new () => { push(item: object): void };
};

/** Follows one run and keeps how sure the model was of each word piece it wrote. */
function followSureness({ LogitsProcessor, LogitsProcessorList }: Transformers) {
  let sum = 0;
  let count = 0;
  class Follow extends LogitsProcessor {
    _call(ids: unknown[][], logits: Iterable<Logits> & { [i: number]: Logits }) {
      // The first step only opens the text.
      if (ids[0].length > 1) {
        const { data } = logits[0];
        let top = -Infinity;
        for (const v of data) if (v > top) top = v;
        let all = 0;
        for (const v of data) all += Math.exp(v - top);
        sum -= Math.log(all);
        count += 1;
      }
      return logits;
    }
  }
  const list = new LogitsProcessorList();
  list.push(new Follow());
  return { list, sure: () => (count ? sum / count : -Infinity) };
}

async function getTranscriber(): Promise<AsrPipeline> {
  if (cachedPipeline) return cachedPipeline;

  const { env, pipeline } = await import('@huggingface/transformers');
  if (!envConfigured) {
    serveOrtFromOwnBuild(env.backends.onnx.wasm);
    env.remotePathTemplate = MODEL_PATH_TEMPLATE;
    envConfigured = true;
  }

  const progressCallback = (info: ProgressPayload) => {
    // Each file also reports itself, and those percentages jump back to 0 with every one.
    if (info.status !== 'progress_total') return;
    const pct =
      typeof info.progress === 'number' ? Math.round(info.progress) : undefined;
    self.postMessage({
      type: 'status',
      status: 'loading',
      // Plain words: the model hears English only, and its file names mean nothing to a creator.
      detail: 'Loading the English speech model',
      progress: pct,
    } satisfies CaptionWorkerResponse);
  };

  const pipelineFactory = pipeline as unknown as (
    task: string,
    model: string,
    opts: Record<string, unknown>,
  ) => Promise<AsrPipeline>;

  loadingModel = true;
  cachedPipeline = await pipelineFactory(
    'automatic-speech-recognition',
    MODEL_ID,
    {
      // Not WebGPU: it can't run these 8-bit weights itself and hands the work back and forth. On 25 Dec 2026
      // it took twice as long as WebAssembly (114 s against 54 s for an 87 s clip, on an RTX 50-series card).
      device: 'wasm',
      dtype: 'q8',
      revision: MODEL_REVISION,
      progress_callback: progressCallback,
    },
  );
  loadingModel = false;
  return cachedPipeline;
}

const TRANSCRIBE_OPTIONS = {
  return_timestamps: 'word',
  // One pass for each piece. It also ends a loop early: no one says this much in 28 seconds.
  max_new_tokens: 224,
};

self.addEventListener('message', async (event: MessageEvent<CaptionWorkerRequest>) => {
  const payload = event.data;
  if (!payload || payload.type !== 'transcribe') return;

  try {
    self.postMessage({
      type: 'status',
      status: 'loading',
      detail: 'Getting the English speech model ready…',
    } satisfies CaptionWorkerResponse);

    const transcriber = await getTranscriber();
    const library = (await import('@huggingface/transformers')) as unknown as Transformers;
    const pieces = speechPieces(payload.audio16k);
    const words: CaptionWord[] = [];
    for (const { from, to } of pieces) {
      self.postMessage({
        type: 'status',
        status: 'transcribing',
        detail: 'Listening for English speech on this device…',
        progress: pieces.length > 1 ? Math.round((from / payload.audio16k.length) * 100) : undefined,
      } satisfies CaptionWorkerResponse);
      const { list, sure } = followSureness(library);
      const heard = await transcriber(payload.audio16k.subarray(from, to), { ...TRANSCRIBE_OPTIONS, logits_processor: list });
      words.push(...wordsHeard(heard.chunks ?? [], sure(), from / 16000));
    }
    self.postMessage({ type: 'result', words } satisfies CaptionWorkerResponse);
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Browser auto-caption worker failed.';
    const kind = loadingModel && isModelDownloadFailure(err) ? 'download' : undefined;
    self.postMessage({ type: 'error', message, kind } satisfies CaptionWorkerResponse);
  }
});
