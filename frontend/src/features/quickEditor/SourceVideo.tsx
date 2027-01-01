import { forwardRef, useImperativeHandle, useLayoutEffect, useRef, type ComponentPropsWithoutRef, type CSSProperties } from 'react';

/**
 * The video a canvas takes its pictures from. Safari draws it as black unless it is in the page, showing,
 * and at its own size, so it sits in a box with no size instead of being hidden or left off the page.
 */
const BOX = { position: 'fixed', top: 0, left: 0, width: 0, height: 0, overflow: 'hidden', pointerEvents: 'none' } satisfies CSSProperties;
const FULL = { position: 'absolute', display: 'block', width: 'auto', height: 'auto', maxWidth: 'none', maxHeight: 'none' } satisfies CSSProperties;

/**
 * An iPhone loads no picture of a video until something plays it, and jumping to a moment isn't enough. So one that
 * has only its length is played silently, and stopped at its first picture. Call the result to stop doing so.
 */
export function wakes(video: HTMLVideoElement): () => void {
  let timer = 0;
  let waking = false;
  let sound = true;
  let at = 0;
  const stop = () => {
    window.clearTimeout(timer);
    window.removeEventListener('click', wake, { capture: true });
    if (!waking) return;
    waking = false;
    video.pause();
    video.muted = !sound;
    // Playing from the very end starts over.
    if (video.readyState > 0 && video.currentTime < at) video.currentTime = at;
  };
  const wake = () => {
    window.removeEventListener('click', wake, { capture: true });
    if (waking || video.readyState !== 1 || !video.paused) return;
    waking = true;
    sound = !video.muted;
    at = video.currentTime;
    video.muted = true;
    video.play().catch((why: Error) => {
      if (!waking) return;
      stop();
      // An iPhone saving its battery only plays after a tap.
      if (why.name === 'NotAllowedError') window.addEventListener('click', wake, { capture: true });
    });
  };
  // Every other browser is about to have the picture by itself.
  const soon = () => { window.clearTimeout(timer); timer = window.setTimeout(wake, 80); };
  video.addEventListener('loadedmetadata', soon);
  video.addEventListener('loadeddata', stop);
  video.addEventListener('emptied', stop);
  return () => {
    stop();
    video.removeEventListener('loadedmetadata', soon);
    video.removeEventListener('loadeddata', stop);
    video.removeEventListener('emptied', stop);
  };
}

/**
 * Loads a file the page already has, and keeps trying. While Safari asks whether to download something, it loads
 * nothing for the page, so the first tries can fail with nothing wrong with the file. Says when to stop waiting for
 * it, and again when it did load. Call the result to stop.
 */
export function keepsLoading(video: HTMLVideoElement, url: string, failed: (it: boolean) => void): () => void {
  let timer = 0;
  let tries = 0;
  const go = () => {
    tries += 1;
    timer = window.setTimeout(missed, Math.min(1000 + tries * 500, 5000));
    video.src = url;
  };
  const missed = () => {
    window.clearTimeout(timer);
    if (tries > 2) failed(true);
    if (tries < 120) timer = window.setTimeout(go, 1000);
  };
  const loaded = () => { window.clearTimeout(timer); failed(false); };
  // A picture that breaks off part way won't get better.
  const bad = () => { if (video.error?.code === 3) { window.clearTimeout(timer); failed(true); } else missed(); };
  video.addEventListener('loadedmetadata', loaded);
  video.addEventListener('error', bad);
  go();
  return () => {
    window.clearTimeout(timer);
    video.removeEventListener('loadedmetadata', loaded);
    video.removeEventListener('error', bad);
  };
}

export const SourceVideo = forwardRef<HTMLVideoElement, ComponentPropsWithoutRef<'video'>>(function SourceVideo(props, ref) {
  const own = useRef<HTMLVideoElement>(null);
  // Handed over once. Doing it again on every draw asks for another draw, and that can go on until the page gives up.
  useImperativeHandle(ref, () => own.current!, []);
  useLayoutEffect(() => {
    const video = own.current!;
    // It says it's ready a moment before it can be drawn. Going to where it already is has it drawn again.
    const again = () => void pictured(video).then((late) => { if (late && video.paused && !video.seeking && video.readyState > 1) video.currentTime = video.currentTime; });
    const rest = wakes(video);
    video.addEventListener('loadeddata', again);
    return () => { rest(); video.removeEventListener('loadeddata', again); };
  }, []);
  return <div aria-hidden="true" style={BOX}><video ref={own} muted playsInline preload="auto" {...props} style={FULL} /></div>;
});

/** The same for one made in code. Call the second to take it out again. */
export function sourceVideo(): [video: HTMLVideoElement, remove: () => void] {
  const box = Object.assign(document.createElement('div'), { ariaHidden: 'true' });
  const video = Object.assign(document.createElement('video'), { muted: true, playsInline: true, preload: 'auto' });
  Object.assign(box.style, BOX, { width: '0', height: '0', top: '0', left: '0' });
  Object.assign(video.style, FULL);
  box.append(video);
  document.body.append(box);
  const rest = wakes(video);
  return [video, () => {
    rest();
    video.pause();
    video.removeAttribute('src');
    video.load();
    box.remove();
  }];
}

/**
 * Waits until the video has a picture to give. Safari says it is there a moment early, and until then draws nothing
 * at all, which a black frame doesn't. After a second whatever there is gets used. Says whether it had to wait.
 */
export async function pictured(video: HTMLVideoElement): Promise<boolean> {
  const dot = document.createElement('canvas');
  dot.width = dot.height = 1;
  const ctx = dot.getContext('2d', { willReadFrequently: true });
  if (!ctx) return false;
  for (let late = false, end = performance.now() + 1000; ; late = true) {
    ctx.drawImage(video, 0, 0, 1, 1);
    if (ctx.getImageData(0, 0, 1, 1).data[3] > 0 || performance.now() > end) return late;
    await new Promise((go) => window.setTimeout(go, 16));
  }
}
