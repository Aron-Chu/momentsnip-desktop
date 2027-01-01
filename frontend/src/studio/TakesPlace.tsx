import { type MouseEvent, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type CSSProperties, type FormEvent, type MutableRefObject } from 'react';
import { placedBoxes } from '../features/quickEditor/formats';
import { clamp, getOutputDimensions, outputTimeToSourceTime, segmentOutputSpans, totalOutputDuration, type QuickEditorState, type SilenceRegion } from '../features/quickEditor/model';
import { motionMs, prefersReducedMotion } from '../features/quickEditor/motion';
import { useScrollFade } from '../features/quickEditor/scrollFade';
import { stageClock } from '../features/quickEditor/stageFrame';
import type { Editor } from '../pages/QuickEditor';
import { inOne, isCaptioned } from './checks';
import { SuIcon, type IconName } from './icons';
import { Mirror } from './media';
import { Answer, CaptionNews, LEFT, MovePicture, Peek, SourceView, Switch, answered, answers, canCaption, example, follow, question, useHandOver, type Next, type Question, type Ways } from './parts';
import { captioning } from '../features/quickEditor/captionNews';
import type { Landing, Moment } from './Compare';
import { ask, cook, flip, ideas, long, untouchedOff, type Recipe } from './takes';

/** A new screen starts at its heading, unless something is open over it. */
export function useHeading() {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => { if (!document.querySelector('dialog[open]')) ref.current?.focus({ preventScroll: true }); }, []);
  return ref;
}

const BARS = 180;

/** What the bar under a video needs: the edit it is of, and the player that plays it. */
type Playable = Pick<Editor, 'state' | 'playhead' | 'isPlaying' | 'togglePlay' | 'handleSeek' | 'waveformBars' | 'sourceAudio'>;

/** How loud the video is from start to end, with a gap where something was cut out. */
function useSoundPath({ state, waveformBars, sourceAudio }: Playable): { d: string; joins: number[] } {
  return useMemo(() => {
    const total = totalOutputDuration(state);
    const levels = Array.from({ length: BARS }, (_, i) => {
      if (!sourceAudio || !waveformBars.length || !(state.sourceDuration > 0)) return 0;
      const { sourceTime, isFrozen, segment } = outputTimeToSourceTime(state, ((i + 0.5) / BARS) * total);
      return isFrozen || segment?.muted ? 0 : waveformBars[clamp(Math.floor((sourceTime / state.sourceDuration) * waveformBars.length), 0, waveformBars.length - 1)] ?? 0;
    });
    const top = Math.max(0.01, ...levels);
    const d = levels.map((level, i) => { const h = Math.max(3, (level / top) * 40); return `M${i * 4 + 2} ${(20 - h / 2).toFixed(1)}v${h.toFixed(1)}`; }).join('');
    const spans = segmentOutputSpans(state);
    const joins = spans.slice(1).filter((_, i) => Math.abs(state.segments[i + 1].sourceStart - state.segments[i].sourceEnd) > 0.05).map((s) => s.start / total);
    return { d, joins };
  }, [state, waveformBars, sourceAudio]);
}

export function Seek({ marks, ...ed }: Playable & { /** The parts a question is about, in output time. */ marks?: readonly SilenceRegion[] }) {
  const at = useSyncExternalStore(ed.playhead.subscribe, () => Math.round(ed.playhead.get() * 20) / 20);
  const total = totalOutputDuration(ed.state);
  const { d, joins } = useSoundPath(ed);
  return (
    <div className="tk-seek">
      <button type="button" className="su-ib" aria-label={ed.isPlaying ? 'Pause' : 'Play'} onClick={ed.togglePlay}><SuIcon name={ed.isPlaying ? 'pause' : 'play'} size={22} /></button>
      <div className="tk-wave" style={{ '--at': total > 0 ? Math.min(1, at / total) : 0 } as CSSProperties}>
        <svg viewBox={`0 0 ${BARS * 4} 40`} preserveAspectRatio="none" aria-hidden="true"><path d={d} /></svg>
        <svg viewBox={`0 0 ${BARS * 4} 40`} preserveAspectRatio="none" aria-hidden="true"><path d={d} /></svg>
        {joins.map((x) => <i key={x} style={{ left: `${x * 100}%` }} />)}
        {marks?.map((m) => <span key={`${m.start} ${m.end}`} className="su-would" style={{ left: `${(m.start / total) * 100}%`, width: `${((m.end - m.start) / total) * 100}%` }} aria-hidden="true" />)}
        <input type="range" min={0} max={total} step={0.05} value={Math.min(at, total)} aria-label="Move through the video" aria-valuetext={`${stageClock(at)} of ${stageClock(total)}`}
          onChange={(e) => ed.handleSeek(e.target.valueAsNumber)}
          onKeyDown={(e) => { if (e.code === 'Space') { e.preventDefault(); ed.togglePlay(); } }} />
      </div>
      <span>{stageClock(at)} / {stageClock(total)}</span>
    </div>
  );
}

/** One thing in the bar over the video. A phone has room for the short name only. */
export function Tool({ icon, name, short, onClick }: { icon: IconName; name: string; short: string; onClick: () => void }) {
  return <button type="button" className="sec sm" aria-label={name} onClick={onClick}><SuIcon name={icon} size={17} /><span className="not-phone">{name}</span><span className="on-phone">{short}</span></button>;
}

/** The picked video goes from where it stood to where it plays now, over the page, so it's plainly the same one. */
function fly(still: HTMLCanvasElement, from: DOMRect, to: DOMRect) {
  if (from.width < 2 || to.width < 2) return;
  Object.assign(still.style, { position: 'fixed', zIndex: '40', left: `${to.left}px`, top: `${to.top}px`, width: `${to.width}px`, height: `${to.height}px`, borderRadius: '18px', transformOrigin: '0 0', pointerEvents: 'none' });
  still.setAttribute('aria-hidden', 'true');
  document.body.append(still);
  const move = still.animate([{ transform: `translate(${from.left - to.left}px, ${from.top - to.top}px) scale(${from.width / to.width}, ${from.height / to.height})` }, { transform: 'none' }], { duration: motionMs('--rf-motion-slide', 280), easing: 'cubic-bezier(.2, .8, .2, 1)' });
  move.onfinish = move.oncancel = () => still.remove();
}

/**
 * Keeps the picked version's last frame up until the same frame is ready behind it, then lets it play on.
 * Without this the layout before the pick shows for a moment, and the picture jumps to the start.
 */
function useLanding(ed: Editor, landing: MutableRefObject<Landing | null>) {
  const cover = useRef<HTMLCanvasElement>(null);
  const player = useRef(ed);
  player.current = ed;
  useEffect(() => {
    const from = landing.current;
    landing.current = null;
    if (!from) return;
    const canvas = cover.current;
    if (canvas && from.still) {
      canvas.width = from.still.width;
      canvas.height = from.still.height;
      canvas.getContext('2d')?.drawImage(from.still, 0, 0);
      canvas.hidden = false;
      if (from.box && !prefersReducedMotion()) fly(from.still, from.box, canvas.getBoundingClientRect());
    }
    const began = performance.now();
    let frame = 0;
    let there = 0;
    const land = () => {
      const { videoEl, stateRef, handleSeek, setIsPlaying } = player.current;
      if (!there && !frame) handleSeek(from.time);
      const { sourceTime } = outputTimeToSourceTime(stateRef.current, from.time);
      if (videoEl && !videoEl.seeking && videoEl.readyState >= 2 && Math.abs(videoEl.currentTime - sourceTime) < 0.1) there += 1;
      // A video that never gets there still can't leave a still picture up.
      if (there < 3 && performance.now() - began < 1500) { frame = requestAnimationFrame(land); return; }
      if (canvas && !canvas.hidden) {
        const gone = () => { canvas.hidden = true; };
        if (prefersReducedMotion()) gone();
        else canvas.animate([{ opacity: 1 }, { opacity: 0 }], { duration: motionMs('--rf-motion', 180), easing: 'ease-out' }).onfinish = gone;
      }
      if (from.playing) setIsPlaying(true);
    };
    const first = requestAnimationFrame(() => { frame = 0; land(); });
    return () => { cancelAnimationFrame(first); cancelAnimationFrame(frame); if (canvas) canvas.hidden = true; };
  }, [landing]);
  return cover;
}

export function TakesResult({ ed, recipe, moment, landing, onRecipe, exported, saved, onDownload, onMake, onPost, onEditor, onAgain, onCaptions }: {
  ed: Editor; recipe: Recipe;
  /** Where the person is in the clip, kept for the versions to open at. */
  moment: MutableRefObject<Moment>; landing: MutableRefObject<Landing | null>;
  /** `live` is one move of a drag, which is all one undo step. */ onRecipe: (recipe: Recipe, text: string, live?: boolean) => void;
  exported: boolean; saved: boolean;
  onDownload: () => void; /** Makes the video, or shows what could spoil it first. */ onMake: () => void; onPost: () => void; onEditor: (tool?: 'captions' | 'layout' | 'sound') => void; onAgain: () => void;
  /** Starts making captions, or stops. */
  onCaptions: () => void;
}) {
  const { state } = ed;
  const heading = useHeading();
  const { rows } = useMemo(() => cook(recipe), [recipe]);
  const cover = useLanding(ed, landing);
  const [orig, setOrig] = useState(false);
  const leaving = useRef(ed);
  leaving.current = ed;
  useLayoutEffect(() => () => {
    const { state: last, playhead, isPlaying } = leaving.current;
    moment.current = { id: recipe.take.id, source: outputTimeToSourceTime(last, playhead.get()).sourceTime, playing: isPlaying };
  }, [moment, recipe]);
  const [text, setText] = useState('');
  const [said, setSaid] = useState<{ /** Null once the answer is about more than one version of it. */ about: Recipe | null; lines: string[]; next?: Next[]; ask?: Question; n: number } | null>(null);
  const shown = said && (said.about === recipe || !said.about) ? said : null;
  const asking = shown?.ask;
  const born = useRef(0);
  if (!born.current) born.current = performance.now();
  const early = (e: MouseEvent) => { if (e.detail && performance.now() - born.current < 500) { e.preventDefault(); e.stopPropagation(); } };
  const list = useRef<HTMLDivElement>(null);
  useScrollFade(list, 'y');
  // On a short window the answer lands below the edge of the list. The box to correct it comes along.
  const reply = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { if (said) reply.current?.closest('form')?.scrollIntoView({ block: 'nearest' }); }, [said]);
  const chips = useMemo(() => ideas(recipe, 0), [recipe]);
  const save = () => { if (exported) onDownload(); else onMake(); };
  const undo = () => { setSaid(null); ed.undo(); };
  // Where the picture sits belongs to the clip, so every switch and version keeps it.
  const latest = useRef(ed);
  latest.current = ed;
  const now = useRef(recipe);
  now.current = recipe;
  const movePicture = (place: (prev: QuickEditorState) => QuickEditorState, live: boolean) => {
    const { clip } = now.current;
    now.current = { ...now.current, clip: { ...clip, base: { ...clip.base, gameRect: place(ed.stateRef.current).gameRect } } };
    onRecipe(now.current, 'Picture moved', live);
  };
  const [mark, setMark] = useState<{ id: string } | null>(null);
  useEffect(() => { if (mark) list.current?.querySelector(`.r-${CSS.escape(mark.id)}`)?.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' }); }, [mark]);
  // A pressed button is gone once it has been, so the answer takes the focus. Somebody typing keeps the box.
  const settle = () => { if (document.activeElement !== box.current) reply.current?.focus(); };
  const tell = (lines: string[]) => { setSaid({ n: (said?.n ?? 0) + 1, about: null, lines }); settle(); };
  const leave = () => { setText(''); tell([LEFT]); };
  const send = (words: string, sure = false, at = ed.playhead.get()) => {
    if (!words.trim()) return;
    const short = sure ? null : answered(asking, words, at, (typed) => ask(recipe, typed, at));
    if (short === 'no') { leave(); return; }
    if (short && 'text' in short) { send(short.text, short.sure, asking!.at); return; }
    const answer = short ? { ...short.again, recipe } : ask(recipe, words, at, sure);
    const did = answer.done.length > 0;
    if (answer.recipe !== recipe) {
      const was = new Set(rows.map((r) => `${r.id} ${r.on} ${r.title}`));
      const changed = cook(answer.recipe).rows.find((r) => !was.has(`${r.id} ${r.on} ${r.title}`));
      setMark(changed ? { id: changed.id } : null);
      onRecipe(answer.recipe, inOne(answer.done));
    }
    const ways: Ways = {
      ed, captions: onCaptions, tool: onEditor, post: onPost, save,
      reset: () => {
        const off = untouchedOff(recipe);
        if (!recipe.asked.length && recipe.off.length === off.length && off.every((id) => recipe.off.includes(id))) return null;
        onRecipe({ ...recipe, off, asked: [] }, 'Back to how it started');
        return state;
      },
    };
    const { line, next } = follow(answer.act, did, ways);
    const q = question(answer, at);
    // The edit has moved on by the time Undo is pressed, so it goes by how things are then.
    const undoIt = () => { const { line: undone } = follow('undo', false, { ...ways, ed: latest.current }); tell(undone ? [undone] : []); };
    setSaid({ n: (said?.n ?? 0) + 1, about: line ? null : answer.recipe, ask: q, lines: [...(did ? [`Done: ${inOne(answer.done)}.`] : []), ...answer.missed, ...(line ? [line] : [])],
      next: q ? answers(q, (yes, sureNow, then) => { send(yes, sureNow, then); settle(); }, leave) : [...(next ? [next] : []), ...(did ? [{ label: 'Undo', icon: 'undo' as const, run: undoIt, soft: true as const }] : [])],
    });
    // What was missed is quoted in the answer, so asking again can't do the rest twice.
    if (answer.done.length || !answer.missed.length || example(q)) setText('');
    else if (q && document.activeElement === box.current) box.current?.select();
  };
  const length = long(totalOutputDuration(state));
  const { width, height } = getOutputDimensions(state.aspect);
  const captionless = !state.captions.lines.some((l) => l.text.trim());
  const { busy, text: news, failed, heardNothing } = captioning(ed.captionStatus);
  const made = ed.captionStatus.state === 'done' && isCaptioned(state) ? state.captions.lines.length : 0;
  const hand = useHandOver(captionless && !heardNothing, () => list.current?.querySelector<HTMLElement>('.r-captions, .tk-type'));
  const camera = height >= width && ed.sourceAspect > 1 && !placedBoxes(state, ed.wall).camera;
  return (
    // The second half of a double click on “Use this” isn't meant for whatever is under it here.
    <div className="place tk-one" onMouseDownCapture={early} onClickCapture={early}>
      <section className={`tk-view${width >= height ? ' flat' : ''}`} aria-label="Your video">
        <div className="tk-bar">
          <Tool icon="copy" name="See the versions" short="Versions" onClick={onAgain} />
          <span className="grow" />
          <span className="tk-bar-r">
          <Peek on={orig} setOn={setOrig} />
          {ed.history.past.length ? <button type="button" className="sec sm" onClick={undo}><SuIcon name="undo" size={17} />Undo</button> : null}
          {ed.history.future.length ? <button type="button" className="su-ib" aria-label="Redo" title="Redo" onClick={() => { setSaid(null); ed.redo(); }}><SuIcon name="redo" size={17} /></button> : null}
          <Tool icon="cut" name="Edit it myself" short="Edit" onClick={() => onEditor()} />
          </span>
        </div>
        <div className="tk-screen">
          <div className="tk-frame" style={{ '--ar': width / height } as CSSProperties} onClick={(e) => { if (!(e.target as Element).closest('button')) ed.togglePlay(); }}>
            <Mirror from={ed.previewCanvasRef} state={state} videoEl={ed.videoEl} playhead={ed.playhead} label="Your video" />
            <MovePicture state={state} sourceAspect={ed.sourceAspect} playing={ed.isPlaying} onStart={() => { ed.beginChange(); ed.setIsPlaying(false); }} onMove={movePicture} onTap={ed.togglePlay} />
            <canvas ref={cover} className="tk-cover" aria-hidden="true" hidden />
          </div>
          {orig ? <div className="tk-orig"><SourceView ed={ed} label="The original, at the same moment" /></div> : null}
        </div>
        <Seek state={state} playhead={ed.playhead} isPlaying={ed.isPlaying} togglePlay={ed.togglePlay} handleSeek={ed.handleSeek} waveformBars={ed.waveformBars} sourceAudio={ed.sourceAudio} marks={asking?.marks} />
      </section>
      <section className="tk-side" aria-labelledby="tk-head">
        <div className="tk-list" ref={list}>
          <h1 id="tk-head" ref={heading} tabIndex={-1}>Here’s your {length} video</h1>
          <p className="sr-only" role="status">It’s {length} long.</p>
          <p className="lead">{recipe.take.id === 'own' ? 'The changes you made in the editor are in it. ' : ''}Switch off anything you don’t want. Your clip itself never changes.</p>
          <div className="tk-rows">
            {rows.map((r) => <Switch key={r.id} className={`r-${r.id}${mark?.id === r.id ? ' new' : ''}`} icon={r.icon} title={r.title} note={r.note} on={r.on} onChange={(on) => { setSaid(null); setMark(null); onRecipe(flip(recipe, r.id, on), `${r.title}: ${on ? 'on' : 'off'}`); }} />)}
          </div>
          <CaptionNews status={ed.captionStatus} />
          {captionless || made || camera ? (
            <div className="tk-more">
              {captionless ? (
                <div className="fix">
                  <SuIcon name="cap" />
                  <span className={failed ? 'bad' : undefined}><b>Captions</b>{(canCaption(ed) && news) || 'It has none yet'}</span>
                  <div className="acts">
                    {busy || !canCaption(ed) || heardNothing ? null : <button type="button" className="sec sm" aria-label={failed ? 'Try again' : 'Make them from what’s said'} onClick={onCaptions} {...hand}>{failed ? 'Try again' : 'Make them'}</button>}
                    {busy ? <button type="button" className="sec sm" aria-label="Stop making captions" onClick={onCaptions} {...hand}>Stop</button>
                      : <button type="button" className="sec sm tk-type" aria-label="Type them in the editor" onClick={() => onEditor('captions')}>Type them</button>}
                  </div>
                </div>
              ) : made ? <div className="fix"><SuIcon name="tick" /><span><b>The captions are in, {made} {made === 1 ? 'line' : 'lines'}.</b></span></div> : null}
              {camera ? <div className="fix"><SuIcon name="user" /><span><b>Your camera</b>Is it in the clip?</span><button type="button" className="sec sm" aria-label="Show where it is in the editor" onClick={() => onEditor('layout')}>Show where it is</button></div> : null}
            </div>
          ) : null}
          {chips.length ? <div className="tk-ideas" role="group" aria-label="Try one of these" onFocus={(e) => e.target.scrollIntoView({ block: 'nearest', inline: 'nearest' })}>{chips.map((idea) => <button key={idea} type="button" className="chip" onClick={() => send(idea)}><SuIcon name="plus" size={15} />{idea}</button>)}</div> : null}
        </div>
        <form className="tk-say" onSubmit={(e: FormEvent) => { e.preventDefault(); send(text); }}>
          <div className="reply" id="tk-heard" ref={reply} role="status" tabIndex={-1} data-ask={asking ? true : undefined}>{shown ? <Answer key={shown.n} lines={shown.lines} next={shown.next} /> : null}</div>
          <label htmlFor="tk-say">{asking ? 'Your answer, or something else to change' : 'Say what else to change'}</label>
          <div className="ask-box">
            <input ref={box} id="tk-say" type="text" maxLength={400} value={text} autoComplete="off" aria-describedby={asking ? 'tk-heard' : undefined} placeholder={example(asking) ?? 'Make it 10 seconds, with a warm look'} onChange={(e) => setText(e.target.value)} />
            <button type="submit" className="sec sm" disabled={!text.trim()}>Do it</button>
          </div>
        </form>
        <div className="tk-end">
          {busy && !exported ? <p>The captions aren’t ready. A video saved now won’t have them.</p> : null}
          {exported ? (
            <>
              <button type="button" className={saved ? 'sec' : 'pri'} onClick={onDownload}><SuIcon name="down" size={18} />{saved ? 'Save it again' : 'Save the video'}</button>
              <button type="button" className={saved ? 'pri' : 'sec'} onClick={onPost}><SuIcon name="send" size={17} />Write the post</button>
            </>
          ) : <button type="button" className="pri" disabled={Boolean(ed.cannotMake) || !ed.timelineReady()} onClick={save}><SuIcon name="down" size={18} />Save the {length} video</button>}
        </div>
      </section>
    </div>
  );
}
