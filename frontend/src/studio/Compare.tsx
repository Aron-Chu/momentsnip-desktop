import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type KeyboardEvent as Key, type MutableRefObject, type RefObject } from 'react';
import { renderMixedAudioBuffer } from '../features/quickEditor/audioEngine';
import { renderCompositeFrame } from '../features/quickEditor/canvasRenderer';
import { captioning } from '../features/quickEditor/captionNews';
import { clamp, getOutputDimensions, keptSourceRanges, outputTimeToSourceTime, segmentSpeedAt, totalOutputDuration, type QuickEditorState } from '../features/quickEditor/model';
import { prefersReducedMotion } from '../features/quickEditor/motion';
import { createPlayheadStore, type PlayheadStore } from '../features/quickEditor/playhead';
import { useScrollFade } from '../features/quickEditor/scrollFade';
import { singleKeysOn } from '../features/quickEditor/singleKeys';
import { stageClock, visibleGameRect } from '../features/quickEditor/stageFrame';
import type { Editor } from '../pages/QuickEditor';
import { SuIcon } from './icons';
import { SourceVideo } from '../features/quickEditor/SourceVideo';
import { openSpeaker } from '../features/quickEditor/speaker';
import { momentIn } from './lineup';
import { CaptionNews, MovePicture, canCaption, useHandOver } from './parts';
import { crops, long, plain, type Offer } from './takes';
import { Tool, useHeading } from './TakesPlace';

export type ChoiceId = 'original' | Offer['id'];
/** The moment of the clip on screen, so leaving and coming back, or picking, never loses the place. */
export type Moment = { id: ChoiceId | null; source: number | null; playing: boolean };
/** The picture and place of the version that was picked. It moves to where it plays next, and stays up until the same frame is ready there. */
export type Landing = { still: HTMLCanvasElement | null; box: DOMRect | null; time: number; playing: boolean };

type Choice = { id: ChoiceId; name: string; line: string; why?: string; state: QuickEditorState; seconds: number; aspect: number; offer: Offer | null };

/* ---------- Sound ---------- */

/** Plays one version at a time. Changing to another fades the first one out as the next comes in. */
class Sound {
  private now: { ctx: AudioContext; node: AudioBufferSourceNode; gain: GainNode } | null = null;
  private turn = 0;
  private made = new Map<string, Promise<AudioBuffer | null>>();
  constructor(private source: AudioBuffer | null) {}
  private render(state: QuickEditorState) {
    // Where the picture sits doesn't change what is heard.
    const key = plain({ ...state, gameRect: { x: 0, y: 0, w: 1, h: 1 } });
    let buffer = this.made.get(key);
    if (!buffer) {
      // A few minutes of sound take real memory, so a long clip keeps one version ready and not four.
      if (state.sourceDuration > 180 || this.made.size > 8) this.made.clear();
      buffer = renderMixedAudioBuffer(this.source, state, null).catch(() => null);
      this.made.set(key, buffer);
    }
    return buffer;
  }
  /** Starts this version at the time `at` gives once its sound is ready. */
  play(state: QuickEditorState, at: () => number) {
    this.stop();
    if (!this.source) return;
    const turn = ++this.turn;
    void this.render(state).then(async (buffer) => {
      if (turn !== this.turn || !buffer) return;
      const ctx = await openSpeaker();
      if (turn !== this.turn) return;
      const offset = Math.max(0, at());
      if (offset >= buffer.duration) return;
      const node = ctx.createBufferSource();
      const gain = ctx.createGain();
      node.buffer = buffer;
      gain.gain.setValueAtTime(0, ctx.currentTime);
      gain.gain.linearRampToValueAtTime(1, ctx.currentTime + 0.04);
      node.connect(gain).connect(ctx.destination);
      node.start(0, offset);
      this.now = { ctx, node, gain };
    }).catch(() => { /* It plays without sound. */ });
  }
  ready(states: readonly QuickEditorState[]) {
    if (this.source && states[0]?.sourceDuration <= 180) states.forEach((state) => void this.render(state));
  }
  stop() {
    this.turn += 1;
    if (!this.now) return;
    const { ctx, node, gain } = this.now;
    const t = ctx.currentTime;
    gain.gain.cancelScheduledValues(t);
    gain.gain.setValueAtTime(gain.gain.value, t);
    gain.gain.linearRampToValueAtTime(0, t + 0.03);
    node.stop(t + 0.04);
    this.now = null;
  }
  close() {
    this.stop();
    this.made.clear();
  }
}

/* ---------- Drawing ---------- */

/** Draws the frame the video is on the way one version shows it, about `wide` pixels wide. */
function drawAs(canvas: HTMLCanvasElement, video: HTMLVideoElement, choice: Choice, time: number, wide: number, stickers: Editor['stickersMapRef']) {
  const ctx = canvas.getContext('2d');
  if (!ctx || video.readyState < 2 || video.videoWidth < 2) return;
  const { width, height } = choice.offer ? getOutputDimensions(choice.state.aspect) : { width: video.videoWidth, height: video.videoHeight };
  // Some cuts copy whole areas of the frame, which only line up at full size.
  const scale = choice.offer && wide > 200 && choice.state.segments.some((s) => s.transitionIn) ? 1 : Math.min(1, wide / width);
  const [w, h] = [Math.max(2, Math.round(width * scale)), Math.max(2, Math.round(height * scale))];
  if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
  if (!choice.offer) { ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.drawImage(video, 0, 0, w, h); return; }
  ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
  try { renderCompositeFrame(ctx, video, video.videoWidth, video.videoHeight, choice.state, time, { stickersMap: stickers.current, filterScale: scale }); } catch { /* The words beside it still say what this one is. */ }
}

/* ---------- The one player ---------- */

type Refs = { video: RefObject<HTMLVideoElement | null>; list: RefObject<HTMLDivElement | null>; back: RefObject<HTMLCanvasElement | null> };
const canvasesIn = (list: HTMLElement | null) => Array.from(list?.querySelectorAll<HTMLCanvasElement>('canvas[data-id]') ?? []);

/**
 * Every version from one video element and one sound, all on the same moment of the clip. The picked one is heard.
 * A version that cut the moment out moves to the nearest one it kept.
 */
function usePlayer(ed: Editor, choices: readonly Choice[], start: MutableRefObject<Moment>, { video, list, back }: Refs) {
  const [id, setId] = useState<ChoiceId>(() => choices.find((c) => c.id === start.current?.id)?.id ?? choices[0].id);
  const [playing, setPlaying] = useState(false);
  const [away, setAway] = useState(0);
  /** Where the picked version is, in its own time. */
  const [playhead] = useState<PlayheadStore>(() => createPlayheadStore(0));
  /** The same moment in the clip, which is what they all share. */
  const [clipAt] = useState<PlayheadStore>(() => createPlayheadStore(0));
  const choice = choices.find((c) => c.id === id) ?? choices[0];
  const latest = useRef({ choice, choices, playing });
  latest.current = { choice, choices, playing };
  const sound = useRef<Sound | null>(null);
  /** When the clock started from, or null while it waits for the picture. */
  const from = useRef<number | null>(null);
  /** The moment asked for, while the picked version can't show it. Going to one that can returns to it. */
  const held = useRef<number | null>(null);
  /** Whether the person went to a moment themselves. Only then is it worth saying that a version cut it out. */
  const chose = useRef(false);
  const chase = useRef({ asked: -1, at: 0, takes: 0.12 });
  const drawn = useRef(0);
  /** Whether this player has shown a frame of its own yet. */
  const seen = useRef(false);
  /** How wide each one is on the screen, in the screen's own pixels. */
  const wide = useRef(new WeakMap<Element, number>());
  /** Whose turn it is, when there isn't time to draw all of them for every frame. */
  const turn = useRef(0);
  /** When one of the others was last drawn. */
  const shared = useRef(0);

  const now = useCallback(() => (from.current === null ? playhead.get() : Math.max(0, (performance.now() - from.current) / 1000)), [playhead]);
  const sourceNow = useCallback(() => held.current ?? outputTimeToSourceTime(latest.current.choice.state, now()).sourceTime, [now]);

  /** Draws the picked one, then as many of the others as there is time for. `all` draws them all, however long it takes. Says whether there was a picture to draw. */
  const paint = useCallback((all: boolean, most = Infinity) => {
    const own = video.current;
    // Until this player has its first frame, the one behind it already has a picture of the clip.
    const el = own && !own.seeking && own.readyState >= 2 ? own : seen.current || !ed.videoEl || ed.videoEl.readyState < 2 ? null : ed.videoEl;
    const source = sourceNow();
    clipAt.set(source);
    if (!el) return false;
    if (el === own) seen.current = true;
    const { choice: active, choices: every } = latest.current;
    const canvases = canvasesIn(list.current);
    const began = performance.now();
    const draw = (one: Choice) => {
      const canvas = canvases.find((c) => c.dataset.id === one.id);
      if (!canvas) return;
      const { time, away: off } = one.id === active.id ? { time: playhead.get(), away: held.current === null ? 0 : 1 } : momentIn(one.state, source);
      drawAs(canvas, el, one, time, wide.current.get(canvas) ?? 320, ed.stickersMapRef);
      canvas.parentElement?.toggleAttribute('data-cut', off > 0.05);
    };
    draw(active);
    const others = every.filter((c) => c.id !== active.id);
    for (let i = 0; i < Math.min(others.length, most); i++) {
      // Where drawing is slow there is never time to spare, so one still gets its turn every quarter of a second.
      if (!all && performance.now() - began >= 12 && (i || began - shared.current < 250)) break;
      shared.current = began;
      draw(others[turn.current++ % others.length]);
    }
    const soft = back.current;
    if (soft) soft.getContext('2d')?.drawImage(el, 0, 0, soft.width, soft.height);
    return true;
  }, [back, clipAt, ed.stickersMapRef, ed.videoEl, list, playhead, sourceNow, video]);

  /** While nothing plays: brings the video to the moment on screen, then draws it. */
  const settle = useCallback(() => {
    const el = video.current;
    if (!el || el.readyState < 1 || el.seeking) return;
    const { sourceTime } = outputTimeToSourceTime(latest.current.choice.state, playhead.get());
    if (Math.abs(el.currentTime - sourceTime) > 0.03 && chase.current.asked !== sourceTime) {
      chase.current.asked = sourceTime;
      el.currentTime = sourceTime;
    } else paint(true);
  }, [paint, playhead, video]);

  /** Goes to a moment of the clip. A version without it shows the nearest one it has, and says so. */
  const seek = useCallback((source: number) => {
    const { time, away: off } = momentIn(latest.current.choice.state, source);
    held.current = off > 0.05 ? source : null;
    chose.current = true;
    setAway(off > 0.05 ? off : 0);
    playhead.set(time);
    clipAt.set(source);
    from.current = null;
    sound.current?.stop();
    settle();
  }, [clipAt, playhead, settle]);

  // One sound for each clip, made ready for every version while the first one plays.
  useEffect(() => {
    const own = new Sound(ed.sourceAudio);
    sound.current = own;
    return () => { own.close(); sound.current = null; };
  }, [ed.sourceAudio]);

  useEffect(() => {
    const el = video.current;
    if (!el) return;
    if (!playing) {
      el.pause();
      sound.current?.stop();
      settle();
      // The browser can say a frame is here a moment before it can be drawn, so it's drawn again.
      let again: number[] = [];
      const show = () => { settle(); again.forEach(clearTimeout); again = [100, 400, 1200].map((ms) => window.setTimeout(() => paint(true), ms)); };
      const events = ['loadedmetadata', 'loadeddata', 'seeked'] as const;
      events.forEach((name) => el.addEventListener(name, show));
      return () => { again.forEach(clearTimeout); events.forEach((name) => el.removeEventListener(name, show)); };
    }
    let frame = 0;
    let warm = false;
    let last = performance.now();
    let behind = false;
    let wait = 60;
    const jump = (source: number, ahead: number) => {
      chase.current = { ...chase.current, asked: source, at: performance.now() };
      el.currentTime = Math.min(source + ahead, Math.max(0, (el.duration || Infinity) - 0.05));
    };
    const landed = () => { if (chase.current.at) chase.current.takes = clamp((performance.now() - chase.current.at) / 1000, 0.02, 0.4); };
    const tick = () => {
      frame = requestAnimationFrame(tick);
      const { choice: { state } } = latest.current;
      // Drawing is only asked for here and done later. Late frames mean it is piling up, which no timer around it shows.
      const began = performance.now();
      behind = began - last > 50;
      last = began;
      // The picture standing in can come up black once on a busy computer, so it's drawn again until this player has its own.
      // It's a still picture, so each time waits longer: drawing it all the time holds up the frame it is waiting for.
      if (!seen.current && began - drawn.current > wait) { drawn.current = began; if (paint(true)) wait = Math.min(wait * 2, 1000); }
      if (el.readyState < 1) return;
      if (from.current === null) {
        // The clock and the sound wait for the first frame, so nothing is heard over a still picture.
        const { sourceTime } = outputTimeToSourceTime(state, playhead.get());
        if (el.seeking) return;
        if (Math.abs(el.currentTime - sourceTime) > 0.08 && Math.abs(chase.current.asked - sourceTime) > 0.001) { jump(sourceTime, 0); return; }
        if (el.readyState < 2) return;
        from.current = performance.now() - playhead.get() * 1000;
        sound.current?.play(state, now);
        if (!warm) { warm = true; sound.current?.ready(latest.current.choices.map((c) => c.state)); }
      }
      let t = now();
      const total = totalOutputDuration(state);
      if (t >= total) {
        t = 0;
        from.current = performance.now();
        sound.current?.play(state, now);
      }
      held.current = null;
      playhead.set(t);
      const { sourceTime, isFrozen, segment, localOut } = outputTimeToSourceTime(state, t);
      if (el.seeking) return;
      const off = el.currentTime - sourceTime;
      const speed = segment ? clamp(segmentSpeedAt(segment, localOut), 0.25, 4) : 1;
      const lately = performance.now() - chase.current.at < 500;
      if (!isFrozen && segment && (off > 0.6 || off < (lately ? -0.45 : -0.18))) { jump(sourceTime, chase.current.takes * speed); return; }
      if (isFrozen || !segment || off > 0.12) el.pause();
      else {
        const rate = clamp(speed * (off < -0.05 ? 1.12 : 1), 0.25, 4);
        if (Math.abs(el.playbackRate - rate) > 0.02) el.playbackRate = rate;
        if (el.paused) void el.play().catch(() => { /* It stays on the frame it has. */ });
      }
      const at = performance.now();
      if (at - drawn.current < 30) return;
      drawn.current = at;
      paint(false, behind ? 1 : Infinity);
    };
    el.addEventListener('seeked', landed);
    tick();
    const away = () => { if (document.hidden) setPlaying(false); };
    document.addEventListener('visibilitychange', away);
    return () => {
      cancelAnimationFrame(frame);
      playhead.set(Math.min(now(), totalOutputDuration(latest.current.choice.state)));
      from.current = null;
      el.removeEventListener('seeked', landed);
      document.removeEventListener('visibilitychange', away);
    };
  }, [playing, video, settle, paint, now, playhead]);

  // Opens where the person was, or at the start. With less motion it waits on the moment itself until it is asked to play.
  useEffect(() => {
    const { source, playing: was } = start.current!;
    const { state, offer } = latest.current.choice;
    const calm = prefersReducedMotion();
    if (source !== null) playhead.set(momentIn(state, source).time);
    else if (calm) {
      const loudest = offer?.recipe.clip.steady ? null : offer?.recipe.clip.loudest ?? null;
      playhead.set(loudest === null ? totalOutputDuration(state) * 0.4 : momentIn(state, loudest).time);
    }
    paint(true);
    if (source === null ? !calm : was) setPlaying(true); else settle();
  }, [paint, playhead, settle, start]); // Once: none of these change while it's open.

  // Each one is drawn for the size it is shown at.
  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return;
    const watch = new ResizeObserver((all) => {
      for (const { target, contentRect } of all) wide.current.set(target, Math.max(120, contentRect.width * Math.min(2, window.devicePixelRatio || 1)));
      if (!latest.current.playing) settle();
    });
    canvasesIn(list.current).forEach((canvas) => watch.observe(canvas));
    return () => watch.disconnect();
  }, [choices.length, list, settle]);

  // A new version, or the same one with the picture moved or captions added, is on screen by the next paint.
  const shown = useRef(choice);
  useLayoutEffect(() => {
    if (shown.current === choice) return;
    const other = shown.current.id !== choice.id;
    shown.current = choice;
    if (!latest.current.playing) settle();
    else if (from.current === null) return;
    else { paint(true); if (other) sound.current?.play(choice.state, now); }
  }, [choice, settle, paint, now]);

  const pick = useCallback((next: ChoiceId) => {
    const { choice: old, choices: every } = latest.current;
    const to = every.find((c) => c.id === next);
    if (!to || to.id === old.id) return;
    const source = sourceNow();
    const { time, away: off } = momentIn(to.state, source);
    held.current = off > 0.05 || (held.current !== null && !latest.current.playing) ? source : null;
    playhead.set(time);
    chase.current.asked = -1;
    // At the same moment the video and the clock carry straight on. Anywhere else they wait for the frame.
    if (from.current !== null) from.current = off > 0.05 ? null : performance.now() - time * 1000;
    if (off > 0.05) sound.current?.stop();
    setAway(off > 0.05 && chose.current ? off : 0);
    setId(to.id);
  }, [playhead, sourceNow]);

  // Playing on, it is soon about a moment that has gone by.
  useEffect(() => {
    if (!away || !playing) return;
    const timer = window.setTimeout(() => setAway(0), 5000);
    return () => window.clearTimeout(timer);
  }, [away, playing, id]);

  const toggle = useCallback(() => {
    const { choice: active, playing: on } = latest.current;
    if (!on && playhead.get() >= totalOutputDuration(active.state) - 0.05) {
      seek(outputTimeToSourceTime(active.state, 0).sourceTime);
      chose.current = false;
    }
    chase.current.asked = -1;
    // Stopping on a moment is choosing it.
    if (on) chose.current = true;
    setPlaying(!on);
  }, [playhead, seek]);
  const leave = useCallback((): Moment => ({ id: latest.current.choice.id, source: sourceNow(), playing: latest.current.playing }), [sourceNow]);
  return { choice, playing, away, clipAt, pick, seek, toggle, leave, now };
}

/* ---------- The screens ---------- */

const PATH = 150;

/**
 * How loud the clip is from start to end, with what the picked version keeps in color. All of them share this one
 * line, so a moment stays in one place and what changes is what is left of it.
 */
function SoundPath({ ed, state, at, playing, onToggle, onSeek }: { ed: Editor; state: QuickEditorState; at: PlayheadStore; playing: boolean; onToggle: () => void; onSeek: (source: number) => void }) {
  const total = ed.state.sourceDuration;
  const time = useSyncExternalStore(at.subscribe, () => Math.round(at.get() * 20) / 20);
  const { waveformBars: levels, sourceAudio } = ed;
  const bars = useMemo(() => {
    const all = Array.from({ length: PATH }, (_, i) => (sourceAudio && levels.length ? levels[Math.floor(((i + 0.5) / PATH) * levels.length)] ?? 0 : 0));
    const top = Math.max(0.01, ...all);
    return all.map((level) => Math.max(3, (level / top) * 40));
  }, [levels, sourceAudio]);
  const kept = useMemo(() => {
    const ranges = keptSourceRanges(state.segments);
    return bars.map((_, i) => { const middle = ((i + 0.5) / PATH) * total; return ranges.some((r) => middle >= r.start && middle <= r.end); });
  }, [bars, state.segments, total]);
  return (
    <div className="tk-seek">
      <button type="button" className="su-ib" aria-label={playing ? 'Pause' : 'Play'} onClick={onToggle}><SuIcon name={playing ? 'pause' : 'play'} size={22} /></button>
      <div className="tk-wave">
        <svg viewBox={`0 0 ${PATH * 4} 44`} preserveAspectRatio="none" aria-hidden="true">
          {bars.map((h, i) => <rect key={i} x={i * 4 + 0.7} y={22 - h / 2} width={2.6} height={h} data-kept={kept[i] || undefined} style={{ '--i': i } as CSSProperties} />)}
        </svg>
        <input type="range" min={0} max={total} step={0.05} value={Math.min(time, total)} aria-label="Move through your clip" aria-valuetext={`${stageClock(time)} of ${stageClock(total)}`}
          onChange={(e) => onSeek(e.target.valueAsNumber)}
          onKeyDown={(e) => { if (e.code === 'Space') { e.preventDefault(); onToggle(); } }} />
      </div>
      <span>{stageClock(time)} / {stageClock(total)}</span>
    </div>
  );
}

/** The clip itself, soft and dark, behind the page. */
const Behind = ({ picture }: { picture: RefObject<HTMLCanvasElement> }) => <div className="front-bg tk-behind" aria-hidden="true"><canvas ref={picture} width={48} height={27} /></div>;

export function TakesWait({ ed, onSkip }: { ed: Editor; onSkip: () => void }) {
  const place = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLCanvasElement>(null);
  const { videoEl } = ed;
  // Their own first picture, so it's plainly their clip being worked on.
  useEffect(() => {
    if (!videoEl) return;
    const draw = () => {
      if (videoEl.readyState < 2) return;
      place.current?.querySelectorAll('canvas').forEach((canvas) => {
        if (canvas !== back.current) {
          canvas.height = Math.min(720, videoEl.videoHeight);
          canvas.width = Math.round((canvas.height * videoEl.videoWidth) / videoEl.videoHeight);
        }
        canvas.getContext('2d')?.drawImage(videoEl, 0, 0, canvas.width, canvas.height);
      });
    };
    draw();
    videoEl.addEventListener('loadeddata', draw);
    videoEl.addEventListener('seeked', draw);
    return () => { videoEl.removeEventListener('loadeddata', draw); videoEl.removeEventListener('seeked', draw); };
  }, [videoEl]);
  return (
    <div className="place tk-pick tk-wait" ref={place}>
      <Behind picture={back} />
      <header className="tk-top">
        <h1 id="tk-head">Making your versions</h1>
        <p className="lead" role="status">Listening for the quiet parts and the loudest moment. This happens on your device.</p>
      </header>
      <div className="tk-choices" aria-hidden="true" style={{ '--take': 9 / 16 } as CSSProperties}><div className="tk-takes" style={{ '--cols': 3, '--rows': 1, '--ar': 9 / 16 } as CSSProperties}>
        {[0, 1, 2].map((i) => <div key={i} className="tk-card" style={{ '--i': i } as CSSProperties}><div className="tk-choice"><span className="tk-pic"><span><canvas width={2} height={2} /></span></span><span className="tk-name"><i /></span></div></div>)}
      </div></div>
      <div className="tk-seek" aria-hidden="true"><div className="tk-wave tk-hole" /></div>
      <div className="tk-end"><button type="button" className="sec" onClick={onSkip}>Skip and edit it myself</button></div>
    </div>
  );
}

/** The clip as it opened, as one more thing to choose. */
function originalOf(offer: Offer, sourceAspect: number): Choice {
  const { base } = offer.recipe.clip;
  const crop = crops(base, sourceAspect);
  const state = { ...base, effects: [], captions: { ...base.captions, enabled: false }, audio: { ...base.audio, normalize: false } };
  return { id: 'original', name: 'Original', line: `Your clip, with nothing cut. ${crop ? `${crop} to fit your usual layout in the editor. ` : ''}You make every change yourself.`, state, seconds: totalOutputDuration(state), aspect: sourceAspect || 16 / 9, offer: null };
}

/**
 * On a phone the versions are a row to swipe, and the one in the middle is the one picked. Anywhere else they are all
 * in sight and this does nothing.
 */
function useSwipe(list: RefObject<HTMLDivElement | null>, id: ChoiceId, pick: (id: ChoiceId) => void) {
  const placed = useRef(false);
  const middle = (el: HTMLElement) => el.offsetLeft + el.offsetWidth / 2;
  const cards = () => Array.from(list.current?.querySelectorAll<HTMLElement>('.tk-card') ?? []);
  const show = useCallback((smooth: boolean) => {
    const row = list.current;
    const card = cards().find((c) => c.dataset.card === id);
    if (!row || !card || row.scrollWidth <= row.clientWidth + 1) return;
    row.scrollTo({ left: middle(card) - row.clientWidth / 2, behavior: smooth && !prefersReducedMotion() ? 'smooth' : 'instant' });
  }, [id, list]);
  useLayoutEffect(() => { show(placed.current); placed.current = true; }, [show]);
  useEffect(() => {
    const row = list.current;
    if (!row) return;
    let timer = 0;
    const rest = () => {
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (row.scrollWidth <= row.clientWidth + 1) return;
        const at = row.scrollLeft + row.clientWidth / 2;
        const near = cards().reduce((best, c) => (Math.abs(middle(c) - at) < Math.abs(middle(best) - at) ? c : best));
        pick(near.dataset.card as ChoiceId);
      }, 110);
    };
    const sized = () => show(false);
    row.addEventListener('scroll', rest, { passive: true });
    window.addEventListener('resize', sized);
    return () => { clearTimeout(timer); row.removeEventListener('scroll', rest); window.removeEventListener('resize', sized); };
  }, [list, pick, show]);
}

export function TakesPick({ ed, offers, start, undone, back, onPick, onCaptions, onFrame }: {
  ed: Editor; offers: readonly Offer[];
  /** Where the person was. Kept up to date when they leave. */
  start: MutableRefObject<Moment>;
  /** Undo led here from a picked version, so Redo leads back to it. */
  undone: boolean;
  /** Where leaving goes: on to the editor, or back to what they had, which may be an edit that is waiting there. */
  back: { label: string; short: string; returns: boolean; edited: boolean; run: () => void };
  /** Null is the original. */
  onPick: (offer: Offer | null, landing: Landing) => void;
  /** Starts making captions for all of them, or stops. */
  onCaptions: () => void;
  /** The picture was moved in its frame, for every version that fills the screen. */
  onFrame: (rect: QuickEditorState['gameRect']) => void;
}) {
  const heading = useHeading();
  const [video, list, scroller, behind] = [useRef<HTMLVideoElement>(null), useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null), useRef<HTMLCanvasElement>(null)];
  useScrollFade(scroller, 'y');
  // The original comes last: it's what is left when none of them will do.
  const choices = useMemo((): Choice[] => [...offers.map((offer): Choice => {
    const { width, height } = getOutputDimensions(offer.state.aspect);
    return { id: offer.id, name: offer.name, line: offer.line, why: offer.why, state: offer.state, seconds: offer.seconds, aspect: width / height, offer };
  }), originalOf(offers[0], ed.sourceAspect)], [offers, ed.sourceAspect]);
  const { choice, playing, away, clipAt, pick, seek, toggle, leave, now } = usePlayer(ed, choices, start, { video, list, back: behind });
  useSwipe(list, choice.id, pick);
  useLayoutEffect(() => () => { start.current = leave(); }, [leave, start]);

  // The one picked by a number key while another has the keyboard takes it along.
  const radios = () => Array.from(list.current?.querySelectorAll<HTMLButtonElement>('[role="radio"]') ?? []);
  const move = useCallback((to: number) => {
    const all = radios();
    const el = all[(to + all.length) % all.length];
    if (!el) return;
    if (all.includes(document.activeElement as HTMLButtonElement)) el.focus({ preventScroll: true });
    pick(el.dataset.id as ChoiceId);
  }, [pick]);
  const at = choices.indexOf(choice);
  const arrows = (e: Key) => {
    const to = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: choices.length - 1 }[e.key];
    if (to === undefined || e.ctrlKey || e.metaKey || e.altKey) return;
    e.preventDefault();
    e.stopPropagation();
    move(to);
  };
  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (document.querySelector('dialog[open]')) return;
      const key = e.key.toLowerCase();
      // Undo would change an edit that isn't on the screen.
      if ((e.ctrlKey || e.metaKey) && ['z', 'y'].includes(key)) { if (!undone || (key === 'z' && !e.shiftKey)) e.preventDefault(); return; }
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing) return;
      if (target?.closest?.('textarea, select, [contenteditable], input:not([type="range"])')) return;
      const loose = !target?.closest?.('button, a, input');
      if (e.code === 'Space' && (loose || target?.matches('[role="radio"][aria-checked="true"]'))) {
        e.preventDefault();
        if (!e.repeat) toggle();
      } else if (loose && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
        e.preventDefault();
        move(at + (e.key === 'ArrowRight' ? 1 : -1));
      } else if (/^[1-9]$/.test(e.key) && Number(e.key) <= choices.length && singleKeysOn()) {
        e.preventDefault();
        move(Number(e.key) - 1);
      }
    };
    window.addEventListener('keydown', keys, true);
    return () => window.removeEventListener('keydown', keys, true);
  }, [undone, toggle, move, at, choices.length]);

  const landing = (): Landing => {
    const from = canvasesIn(list.current).find((c) => c.dataset.id === choice.id);
    const still = from && from.width > 2 ? Object.assign(document.createElement('canvas'), { width: from.width, height: from.height }) : null;
    if (still) still.getContext('2d')?.drawImage(from!, 0, 0);
    return { still, box: still ? from!.getBoundingClientRect() : null, time: Math.min(now(), choice.seconds), playing };
  };
  const { clip } = offers[0].recipe;
  const captioned = offers.some((o) => o.rows.some((r) => r.id === 'captions'));
  const { busy, text, failed, heardNothing } = captioning(ed.captionStatus);
  const making = canCaption(ed) && (busy || !(captioned || heardNothing));
  const hand = useHandOver(making, () => radios().find((el) => el.tabIndex === 0));
  const kept = choice.offer ? visibleGameRect(choice.state, ed.sourceAspect) : null;
  const captions = captioned ? 'Captions are in all of them but the original.' : making ? 'Captions aren’t in any of them yet.' : 'Captions aren’t in any of them. You can add your own after.';
  const fewer = !clip.hasSound ? 'There’s no sound to find a loudest moment in.' : clip.steady ? 'The sound stays at one level, so there’s no big moment to cut to.' : '';
  // Tall ones stand side by side. Wide ones go two to a row, or they would be thin strips.
  const shape = choices[0].aspect;
  const cols = shape >= 1 ? Math.min(2, offers.length) : offers.length;
  const card = (c: Choice, i: number) => {
    const on = c.id === choice.id;
    return (
      <div key={c.id} className={c.offer ? 'tk-card' : 'tk-card tk-own'} data-card={c.id} style={{ '--ar': c.aspect, '--i': i } as CSSProperties}>
        <button type="button" role="radio" className="tk-choice" data-id={c.id} aria-checked={on} tabIndex={on ? 0 : -1} aria-keyshortcuts={`${i + 1}`} onClick={() => (on ? toggle() : pick(c.id))}
          aria-label={`${c.name}, ${long(c.seconds)}. ${c.line}${c.why ? ` ${c.why}.` : ''}`}>
          <span className="tk-pic" aria-hidden="true"><span>
            <canvas data-id={c.id} width={2} height={2} />
            {c.offer ? null : kept && (kept.w < 0.98 || kept.h < 0.98) ? <i style={{ left: `${kept.x * 100}%`, top: `${kept.y * 100}%`, width: `${kept.w * 100}%`, height: `${kept.h * 100}%` }} /> : null}
            <em>Cut here</em>
          </span></span>
          <span className="tk-name"><b>{c.name}</b><small>{long(c.seconds)}</small></span>
        </button>
        {on && c.offer ? <MovePicture state={c.state} sourceAspect={ed.sourceAspect} playing={playing} onStart={() => { if (playing) toggle(); }} onMove={(place) => onFrame(place(c.state).gameRect)} onTap={toggle} /> : null}
      </div>
    );
  };
  return (
    <div className="place tk-pick">
      <Behind picture={behind} />
      <header className="tk-top">
        {back.returns ? <Tool icon="undo" name={back.label} short={back.short} onClick={back.run} /> : null}
        <h1 id="tk-head" ref={heading} tabIndex={-1}>Which one do you like?</h1>
        {back.edited ? <p className="lead">Picking one starts from the clip again, and Undo brings back your edit.</p> : null}
      </header>
      <div className="tk-choices" role="radiogroup" aria-label="Versions of your clip" ref={list} onKeyDown={arrows} style={{ '--take': shape } as CSSProperties}>
        <div className="tk-takes" style={{ '--cols': cols, '--rows': Math.ceil(offers.length / cols), '--ar': shape } as CSSProperties}>{choices.slice(0, -1).map(card)}</div>
        {card(choices[choices.length - 1], choices.length - 1)}
      </div>
      <SoundPath ed={ed} state={choice.state} at={clipAt} playing={playing} onToggle={toggle} onSeek={seek} />
      <section className="tk-now" aria-labelledby="tk-now" ref={scroller}>
        <h2 id="tk-now">{choice.name}</h2>
        <p>{choice.line}{choice.why ? <span className="tk-why"> {choice.why}.</span> : null}</p>
        <p className="tk-away" role="status">{away ? `“${choice.name}” cut that moment. This is the nearest part, ${away < 0.95 ? 'under a second' : long(away)} away.` : ''}</p>
        {choice.offer ? <ul>{choice.offer.rows.filter((r) => r.on).map((r) => <li key={r.id}><SuIcon name="check" size={20} />{r.done}</li>)}</ul> : null}
        <CaptionNews status={ed.captionStatus} />
        <p className={failed ? 'tk-note bad' : 'tk-note'}>{text ? `${text}${heardNothing ? ' You can type your own captions after.' : ''}` : [fewer, captions].filter(Boolean).join(' ')}</p>
        {making ? <span {...hand}><button type="button" className="sec sm" onClick={onCaptions}><SuIcon name={busy ? 'x' : 'cap'} size={17} />{busy ? 'Stop making captions' : 'Make captions'}</button></span> : null}
      </section>
      <div className="tk-end">
        <button type="button" className="pri" aria-label={choice.offer ? `Use this: ${choice.name}, ${long(choice.seconds)}` : 'Edit it myself: Original'} onClick={() => onPick(choice.offer, landing())}>{choice.offer ? 'Use this' : 'Edit it myself'}</button>
        {back.returns || !choice.offer ? null : <button type="button" className="sec" aria-label={back.label} onClick={back.run}><span className="not-phone">{back.label}</span><span className="on-phone">Edit it myself</span></button>}
      </div>
      <span className="sr-only" role="status">{choice.name} is picked</span>
      <SourceVideo ref={video} src={ed.sourceUrl ?? undefined} />
    </div>
  );
}
