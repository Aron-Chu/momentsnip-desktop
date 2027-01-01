/** One decoder and one bounded contact sheet per mounted source. */
export function mountFilmstrip(canvas: HTMLCanvasElement, url: string): () => void {
  const ctx = canvas.getContext('2d');
  const sheet = document.createElement('canvas');
  const stills = sheet.getContext('2d');
  if (!ctx || !stills) return () => {};
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.preload = 'auto';
  let count = 0,
    captured = 0,
    tile = 0,
    stopped = false,
    deadline = 0;
  // Limit a stalled seek, not the total time allowed to decode a long GOP.
  function watchSeek() {
    clearTimeout(deadline);
    deadline = window.setTimeout(release, 12000);
  }
  canvas.dataset.frames = 'loading';
  const paint = () => {
    if (!captured || !canvas.clientWidth || !canvas.clientHeight) return;
    const scale = Math.min(2, devicePixelRatio || 1, 4096 / canvas.clientWidth, 144 / canvas.clientHeight);
    const w = Math.max(1, Math.round(canvas.clientWidth * scale)),
      h = Math.max(1, Math.round(canvas.clientHeight * scale));
    canvas.width = w;
    canvas.height = h;
    const columns = Math.max(1, Math.ceil((w * sheet.height) / (h * tile)));
    const sw = Math.min(tile, (w * sheet.height) / (columns * h));
    for (let i = 0; i < columns; i++) {
      const index = Math.floor(((i + 0.5) * count) / columns);
      if (index >= captured) break;
      ctx!.drawImage(
        sheet,
        index * tile + (tile - sw) / 2,
        0,
        sw,
        sheet.height,
        Math.round((i * w) / columns),
        0,
        Math.round(((i + 1) * w) / columns) - Math.round((i * w) / columns),
        h,
      );
    }
  };
  function start() {
    if (!Number.isFinite(video.duration) || video.duration <= 0 || !video.videoWidth || !video.videoHeight)
      return release();
    sheet.height = 80;
    tile = Math.max(48, Math.min(160, Math.round((80 * video.videoWidth) / video.videoHeight)));
    const columns = Math.ceil((canvas.clientWidth * 80) / (Math.max(1, canvas.clientHeight) * tile));
    count = Math.max(1, Math.min(24, Math.max(6, Math.ceil(video.duration * 2), columns)));
    sheet.width = tile * count;
    video.addEventListener('seeked', capture);
    watchSeek();
    video.currentTime = (0.5 / count) * video.duration;
  }
  function capture() {
    if (stopped) return;
    try {
      const w = video.videoWidth,
        h = video.videoHeight,
        sw = Math.min(w, (h * tile) / sheet.height),
        sh = Math.min(h, (w * sheet.height) / tile);
      stills!.drawImage(video, (w - sw) / 2, (h - sh) / 2, sw, sh, captured * tile, 0, tile, sheet.height);
      captured++;
      paint();
      if (captured === count) return release();
      watchSeek();
      video.currentTime = ((captured + 0.5) / count) * video.duration;
    } catch {
      release();
    }
  }
  function release() {
    if (stopped) return;
    stopped = true;
    canvas.dataset.frames = count && captured === count ? 'ready' : 'incomplete';
    clearTimeout(deadline);
    video.removeEventListener('loadeddata', start);
    video.removeEventListener('seeked', capture);
    video.removeEventListener('error', release);
    video.removeAttribute('src');
    video.load();
  }
  const observer = new ResizeObserver(paint);
  observer.observe(canvas);
  watchSeek();
  video.addEventListener('loadeddata', start, { once: true });
  video.addEventListener('error', release, { once: true });
  video.src = url;
  return () => {
    observer.disconnect();
    release();
    delete canvas.dataset.frames;
    captured = 0;
    sheet.width = canvas.width = 1;
  };
}
