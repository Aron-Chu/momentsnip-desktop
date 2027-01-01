/** Untimed WebM needs a packet scan. For timed MP4s, check for a trailing
 * partial AAC packet before choosing the initial out point. */
export async function measureVideoEnd(file: File, signal: AbortSignal, duration?: number): Promise<number | null> {
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
  if (signal.aborted) return null;
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  const dispose = () => input.dispose();
  signal.addEventListener('abort', dispose, { once: true });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track) return null;
    if (duration !== undefined) {
      const audio = await input.getPrimaryAudioTrack();
      if (!audio || await audio.getCodec() !== 'aac') return null;
      const rate = await audio.getSampleRate();
      if (!(rate > 0)) return null;
      const end = await track.getDurationFromMetadata();
      if (end === null || end <= 0.1 || end >= duration || duration - end > 1024 / rate) return null;
      // Edit lists and reordered frames can make track metadata approximate.
      const actual = await track.computeDuration();
      return actual > 0.1 && actual < duration && duration - actual <= 1024 / rate ? actual : null;
    }
    const end = await track.computeDuration();
    return Number.isFinite(end) && end > 0.1 ? end : null;
  } finally {
    signal.removeEventListener('abort', dispose);
    dispose();
  }
}

/** What a new edit is saved at: every picture of a 60 a second clip is kept, where this device can make that. */
export async function startingFps(recorded: number | null): Promise<30 | 60> {
  if (!recorded || recorded <= 45) return 30;
  try {
    const { canEncodeVideo, Quality } = await import('mediabunny');
    return await canEncodeVideo('avc', { width: 1080, height: 1920, frameRate: 60, quality: new Quality('high') }) ? 60 : 30;
  } catch { return 30; }
}

/** How many pictures a second the clip was recorded at, from its first ones. Null when the file doesn't say. */
export async function measureVideoRate(file: File, signal: AbortSignal): Promise<number | null> {
  const { ALL_FORMATS, BlobSource, Input } = await import('mediabunny');
  if (signal.aborted) return null;
  const input = new Input({ formats: ALL_FORMATS, source: new BlobSource(file) });
  try {
    const track = await input.getPrimaryVideoTrack();
    const rate = track ? (await track.computePacketStats(120)).averagePacketRate : 0;
    return !signal.aborted && Number.isFinite(rate) && rate > 0 ? rate : null;
  } catch {
    return null;
  } finally {
    input.dispose();
  }
}
