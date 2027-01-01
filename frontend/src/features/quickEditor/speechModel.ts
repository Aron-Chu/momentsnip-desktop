/**
 * The speech model that writes captions, pinned to one Hugging Face commit so an upstream push cannot
 * change what runs here. To change it, change all of this together: the size is what people are told
 * before they agree to download it.
 */
export const SPEECH_MODEL = {
  id: 'onnx-community/whisper-base.en_timestamped',
  revision: 'fa239a41836c3305f6beec180e5940f3823ff5b8',
  /** Encoder, decoder and word list together, in the q8 files the caption worker loads. */
  megabytes: 79,
} as const;
