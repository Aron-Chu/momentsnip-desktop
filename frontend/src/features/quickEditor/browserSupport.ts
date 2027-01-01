import { drawsFilters } from './canvasFilter.js';
import { ELSEWHERE, WHO } from './here.js';

/**
 * The one sentence for a browser that can't make the video, or can't make it look right. The editor says it when the page
 * opens, before any editing, and again wherever making a file fails for that reason.
 */
export const CANNOT_MAKE_MP4 =
  `${WHO} can’t make the finished video properly. ${ELSEWHERE}`;

type EncoderCheck = {
  isConfigSupported?: (config: {
    codec: string;
    width: number;
    height: number;
    bitrate: number;
    framerate: number;
  }) => Promise<{ supported?: boolean }>;
};

/**
 * Whether this browser draws the edit as it should look and its video encoder makes H.264, asked when the editor opens. It asks for a
 * modest picture, so a yes here can still be a no at one output size: the export says that itself.
 */
export async function canMakeMp4(
  encoder: EncoderCheck | undefined = (globalThis as { VideoEncoder?: EncoderCheck }).VideoEncoder,
  filters: boolean = drawsFilters,
): Promise<boolean> {
  if (!filters || typeof encoder?.isConfigSupported !== 'function') return false;
  try {
    const answer = await encoder.isConfigSupported({
      codec: 'avc1.42001f',
      width: 1280,
      height: 720,
      bitrate: 2_000_000,
      framerate: 30,
    });
    return answer.supported === true;
  } catch {
    return false;
  }
}
