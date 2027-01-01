import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type FormEvent, type ReactNode } from 'react';
import { WHO } from '../features/quickEditor/here';
import EditorTimeline, { ClipTools, type PickedRef, type TimelineRow } from '../features/quickEditor/EditorTimeline';
import { titleNote } from '../features/quickEditor/captionFonts';
import { fxSpec } from '../features/quickEditor/fx/catalog';
import { soundSeconds } from '../features/quickEditor/fx/sounds';
import { playPreviewSfx } from '../features/quickEditor/audioEngine';
import { GUIDE_BANDS } from '../features/quickEditor/deck';
import { SFX_LABELS, effectName } from '../features/quickEditor/labels';
import {
  clipLimits, cutOutputRange, cutParts, followFreezes, getOutputDimensions, isHookSegment, keptSourceRanges, nextCaption, putAllBack, putBack, retimeEditedLine, segmentOutputSpans, setClipEdge, totalOutputDuration, typedCaption,
  type CaptionLine, type EditorEffect, type QuickEditorState, type SilenceRegion,
} from '../features/quickEditor/model';
import { stageClock, typedSeconds } from '../features/quickEditor/stageFrame';
import { Fader, Segmented } from '../features/quickEditor/ui';
import { heldWhile, type Editor } from '../pages/QuickEditor';
import { EditorBar, partTimes } from './EditorBar';
import { SuIcon, type IconName } from './icons';
import { ColorTool, EffectsTool } from './Library';
import LooksTool from './Looks';
import { CaptionsTool, LayoutTool, SoundTool } from './Tools';
import { inOne } from './checks';
import { Answer, CaptionNews, FeedOver, LEFT, MovePicture, Original, Peek, SourceView, Switch, answered, answers, canCaption, example, follow, question, useHandOver, type Change, type FeedApp, type Next, type Question, type Ways } from './parts';
import { captioning } from '../features/quickEditor/captionNews';
import { prefersReducedMotion } from '../features/quickEditor/motion';
import { same } from './takes';
import { clearOfButtons, loudestNow, makeReady, willDo, withLoudZoom, zoomOnLoudest } from './ready';
import { doWhatISay } from './say';

export type Tool = 'layout' | 'looks' | 'captions' | 'effects' | 'sound' | 'color';
export const TOOLS: ReadonlyArray<[Tool, string, IconName]> = [
  ['layout', 'Layout', 'layout'], ['looks', 'Looks', 'looks'], ['captions', 'Captions', 'cap'], ['effects', 'Effects', 'zap'], ['sound', 'Sound', 'sound'], ['color', 'Color', 'color'],
];

const NO_BARS: number[] = [];

type Props = {
  ed: Editor;
  on: boolean;
  /** The way back to the finished versions. */
  again: { label: string; run: () => void };
  change: Change;
  loudest: number | null;
  tool: Tool;
  setTool: (tool: Tool) => void;
  sheet: 'panel' | 'right' | null;
  setSheet: (sheet: 'panel' | 'right' | null) => void;
  picked: PickedRef | null;
  setPicked: (ref: PickedRef | null) => void;
  onRemovePicked: () => void;
  /** The look picked in Looks, before it's used. */
  look: string;
  setLook: (id: string) => void;
  onClips: () => void;
  onFinish: () => void;
  /** Saving and posting, beside the picture, while that's what the person is doing. */
  finishing: ReactNode;
  /** The app whose buttons go over the picture meanwhile. */
  feed: { app: FeedApp; title: string };
  /** A request typed somewhere else, for the box here to carry out. */
  asked: { n: number; words: string } | null;
  /** Where a typed request can lead that isn't a change to the video. */
  ways: Pick<Ways, 'captions' | 'post' | 'save' | 'reset'>;
};

/** One end of a clip, in seconds of the video it came from: typed, or a tenth at a time. */
function ClipEnd({ name, value, min, max, onSet }: { name: string; value: number; min: number; max: number; onSet: (seconds: number) => void }) {
  const [typed, setTyped] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const id = useId();
  const settle = () => {
    if (typed === null) return;
    const to = typedSeconds(typed);
    // What can't be read stays there to be put right.
    if (to === null) { setNote('Type a time like 4.5 or 0:04.5.'); return; }
    setTyped(null);
    setNote(to > max + 0.05 ? `${max.toFixed(1)} s is as late as it goes.` : to < min - 0.05 ? `${min.toFixed(1)} s is as early as it goes.` : '');
    if (Math.abs(to - value) > 0.004) onSet(to);
  };
  // A button at its limit keeps the focus, so the keyboard isn't sent back to the top of the page.
  const step = (by: number, label: string, icon: IconName) => {
    const stop = by < 0 ? value - min < 0.01 : max - value < 0.01;
    return <button type="button" className="su-ib" aria-label={`${name} 0.1 s ${label}`} title={stop ? `It can’t go ${label}` : `0.1 s ${label}`} aria-disabled={stop || undefined}
      onClick={() => { if (stop) return; setTyped(null); setNote(''); onSet(value + by); }}><SuIcon name={icon} size={17} /></button>;
  };
  return (
    <div className="end">
      <label><span>{name}</span><input type="text" inputMode="decimal" value={typed ?? value.toFixed(1)} aria-invalid={Boolean(typed !== null && note)} aria-describedby={id}
        onChange={(e) => { setTyped(e.target.value); setNote(''); }} onBlur={settle}
        onKeyDown={(e) => { if (e.key === 'Enter') settle(); else if (e.key === 'Escape') { setTyped(null); setNote(''); } }} /><i>s</i></label>
      {step(-0.1, 'earlier', 'minus')}
      {step(0.1, 'later', 'plus')}
      <p id={id} role="status">{note}</p>
    </div>
  );
}

type Head = (name: string, stays?: string) => ReactNode;

/** One part of the clip on the timeline: which footage it plays, and how. */
function PickedClip({ ed, id, head }: { ed: Editor; id: string; head: Head }) {
  const { state, handleSeek } = ed;
  const at = state.segments.findIndex((s) => s.id === id);
  const seg = state.segments[at];
  // The preview goes to the end that was moved, so it isn't set blind.
  const moved = useRef<'start' | 'end' | null>(null);
  useEffect(() => {
    const span = segmentOutputSpans(state)[state.segments.findIndex((s) => s.id === id)];
    if (moved.current && span) handleSeek(moved.current === 'start' ? span.start : Math.max(span.start, span.end - 1 / state.fps));
    moved.current = null;
  }, [state, id, handleSeek]);
  const limits = clipLimits(state, id);
  if (!seg || !limits) return null;
  const hook = isHookSegment(seg);
  const hooks = state.segments.filter(isHookSegment).length;
  const name = hook ? 'Opening hook' : state.segments.length - hooks > 1 ? `Part ${at + 1 - hooks}` : 'Whole clip';
  const set = (edge: 'start' | 'end') => (to: number) => { moved.current = edge; ed.commit((prev) => setClipEdge(prev, id, edge, to)); };
  return (
    <section className="insp" aria-label={name}>
      {head(name, state.segments.length < 2 ? 'There would be nothing left' : undefined)}
      <p className="quiet">{partTimes(state, at)}</p>
      {hook ? null : <div className="ends"><ClipEnd key={`s${id}`} name="Starts at" value={seg.sourceStart} {...limits.start} onSet={set('start')} /><ClipEnd key={`e${id}`} name="Ends at" value={seg.sourceEnd} {...limits.end} onSet={set('end')} /></div>}
      <ClipTools state={state} commit={ed.commit} id={id} silent={ed.sourceSound?.kind === 'none'} />
    </section>
  );
}

/** What is picked on the timeline, with the few things worth changing about it. */
function Picked({ ed, picked, onRemove, onClose, onNextCaption, onStyle }: { ed: Editor; picked: PickedRef; onRemove: () => void; onClose: () => void; /** Null when there is no room for one. */ onNextCaption: (() => void) | null; /** To where every caption's look is set. */ onStyle: () => void }) {
  const { state, tweak } = ed;
  const total = totalOutputDuration(state);
  const head: Head = (name, stays) => (
    <div className="head">
      <h2>{name}</h2>
      <button type="button" className="su-ib" aria-label={`Remove ${name}`} title={stays ?? 'Remove (Delete)'} disabled={Boolean(stays)} onClick={onRemove}><SuIcon name="trash" /></button>
      <button type="button" className="su-ib done" aria-label="Done" title="Done" onClick={onClose}><SuIcon name="x" /></button>
    </div>
  );
  if (picked.kind === 'clip') return <PickedClip ed={ed} id={picked.id} head={head} />;
  if (picked.kind === 'effect') {
    const eff = state.effects.find((e) => e.id === picked.id);
    if (!eff) return null;
    const spec = fxSpec(eff.fx);
    const set = (key: string, patch: Partial<EditorEffect>) => tweak(`fx:${eff.id}:${key}`, (prev) =>
      followFreezes(prev, { ...prev, effects: prev.effects.map((e) => (e.id === eff.id ? { ...e, ...patch } : e)) }));
    return (
      <section className="insp" aria-label={effectName(eff)}>
        {head(effectName(eff))}
        {spec ? <p className="quiet">{spec.blurb}</p> : null}
        {spec?.label !== undefined || eff.type === 'callout' ? (
          <>
            <label>Words<input type="text" dir="auto" maxLength={40} value={eff.label ?? ''} onChange={(e) => set('label', { label: e.target.value })} /></label>
            <p className="quiet" role="status">{titleNote(eff.label ?? '', ed.fontNews.titleLacks)}</p>
          </>
        ) : null}
        <Fader label="Lasts" value={Number(eff.duration.toFixed(1))} min={0.1} max={Math.max(0.2, Number(Math.min(12, total - eff.start).toFixed(1)))} step={0.1} unit=" s" onChange={(v) => set('duration', { duration: v })} />
        {eff.type === 'freeze_frame' ? null : (
          <Fader label="Strength" value={Math.round(eff.intensity * 100)} min={5} max={100} unit="%" onChange={(v) => set('amount', { intensity: v / 100 })} />
        )}
        {ed.stacked && eff.type !== 'freeze_frame' ? (
          <Segmented label="Where" size="sm" value={eff.target} onChange={(target) => set('target', { target })}
            options={[{ value: 'both', label: 'All of it' }, { value: 'cam', label: 'Camera' }, { value: 'game', label: 'Game' }]} />
        ) : null}
      </section>
    );
  }
  if (picked.kind === 'caption') {
    const line = state.captions.lines.find((l) => l.id === picked.id);
    if (!line) return null;
    const setLine = (end: 'start' | 'end', at: number) => tweak(`caption-${end}:${line.id}`, (prev) => ({
      ...prev, captions: { ...prev.captions, lines: prev.captions.lines.map((l) => (l.id === line.id ? retimeLine(l, end === 'start' ? at : l.start, end === 'end' ? at : l.end) : l)).sort((a, b) => a.start - b.start) },
    }));
    return (
      <section className="insp" aria-label="Caption">
        {head('Caption')}
        <label>Words
          <textarea rows={3} dir="auto" maxLength={300} placeholder="Type the caption" value={line.text} onChange={(e) => tweak(`caption:${line.id}`, (prev) => ({
            ...prev, captions: { ...prev.captions, lines: prev.captions.lines.map((l) => (l.id === line.id ? retimeEditedLine(l, e.target.value) : l)) },
          }))} />
        </label>
        <ClipEnd name="Starts" value={line.start} min={0} max={line.end - 0.2} onSet={(at) => setLine('start', at)} />
        <ClipEnd name="Ends" value={line.end} min={line.start + 0.2} max={totalOutputDuration(state)} onSet={(at) => setLine('end', at)} />
        <button type="button" className="sec" onClick={onStyle}><SuIcon name="looks" size={16} />Change how captions look</button>
        <button type="button" className="sec" disabled={!onNextCaption} title={onNextCaption ? undefined : 'There’s no room for another'} onClick={() => onNextCaption?.()}><SuIcon name="plus" size={16} />Add the next caption</button>
      </section>
    );
  }
  if (picked.kind === 'sfx') {
    const cue = state.audio.sfxCues.find((c) => c.id === picked.id);
    if (!cue) return null;
    const name = SFX_LABELS[cue.kind];
    return (
      <section className="insp" aria-label={name}>
        {head(name)}
        <Fader label="Volume" value={Math.round(cue.volume * 100)} min={5} max={100} unit="%" onChange={(v) => tweak(`sfx:${cue.id}`, (prev) => ({
          ...prev, audio: { ...prev.audio, sfxCues: prev.audio.sfxCues.map((c) => (c.id === cue.id ? { ...c, volume: v / 100 } : c)) },
        }))} />
        <button type="button" className="sec" onClick={() => void playPreviewSfx(cue.kind, cue.volume)}><SuIcon name="play" size={16} />Hear it, {soundSeconds(cue.kind).toFixed(1)} s</button>
      </section>
    );
  }
  const sticker = state.stickers.find((s) => s.id === picked.id);
  if (!sticker) return null;
  return (
    <section className="insp" aria-label="Sticker">
      {head('Sticker')}
      <Fader label="Size" value={Math.round(sticker.scale * 100)} min={20} max={300} unit="%" onChange={(v) => tweak(`sticker:${sticker.id}`, (prev) => ({
        ...prev, stickers: prev.stickers.map((s) => (s.id === sticker.id ? { ...s, scale: v / 100 } : s)),
      }))} />
    </section>
  );
}

/** How many cut parts are listed before the rest are asked for. */
const CUTS_SHOWN = 6;

/** Every part of the video the edit leaves out, each with its way back. */
function CutOut({ ed, change }: { ed: Editor; change: Change }) {
  const { state } = ed;
  const [all, setAll] = useState(false);
  const parts = useMemo(() => cutParts(state), [state]);
  const box = useRef<HTMLElement>(null);
  if (!parts.length) return null;
  const why = (p: SilenceRegion) => {
    const quiet = ed.silences.reduce((sum, s) => sum + Math.max(0, Math.min(p.end, s.end) - Math.max(p.start, s.start)), 0);
    return quiet > 0.6 * (p.end - p.start) ? 'quiet' : p.start < 0.05 ? 'before the start' : p.end > state.sourceDuration - 0.05 ? 'after the end' : 'cut';
  };
  // The pressed button goes with its row, so the next one takes the focus, or the list above.
  const back = (text: string, next: QuickEditorState, row: number) => {
    const column = box.current?.closest<HTMLElement>('.right');
    change(text, next);
    requestAnimationFrame(() => {
      const left = column?.querySelectorAll<HTMLElement>('.cuts li button') ?? [];
      (left[Math.min(row, left.length - 1)] ?? column?.querySelector<HTMLElement>('.found'))?.focus();
    });
  };
  const gone = parts.reduce((sum, p) => sum + p.end - p.start, 0);
  return (
    <section className="cuts" aria-label="Cut out" ref={box}>
      <h2>Cut out</h2>
      <p className="quiet">{gone.toFixed(1)} s in {parts.length} {parts.length === 1 ? 'place' : 'places'}. The clip is {totalOutputDuration(state).toFixed(1)} s now, from {state.sourceDuration.toFixed(1)} s.</p>
      <ul>
        {(all ? parts : parts.slice(0, CUTS_SHOWN)).map((p, i) => {
          const when = `${stageClock(p.start)} to ${stageClock(p.end)}`;
          return (
            <li key={p.start}><span><b>{when}</b>{(p.end - p.start).toFixed(1)} s, {why(p)}</span>
              <button type="button" className="sec sm" aria-label={`Put back ${when}`} onClick={() => back('Footage put back', putBack(state, p), i)}>Put back</button></li>
          );
        })}
      </ul>
      {parts.length > 1 ? (
        <div className="row">
          <button type="button" className="sec" onClick={() => back('All the footage put back', putAllBack(state), 0)}>Put all back</button>
          {parts.length > CUTS_SHOWN ? <button type="button" className="su-tb" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${parts.length}`}</button> : null}
        </div>
      ) : null}
    </section>
  );
}

/** What Tiltup found in the clip, each on its own switch. */
function Found({ ed, change, loudest, openTool }: { ed: Editor; change: Change; loudest: number | null; openTool: (tool: Tool) => void }) {
  const { state } = ed;
  const [ask, setAsk] = useState(false);
  const quiet = ed.deadAir.seconds;
  const count = ed.silences.length;
  // What was cut stays cut however it was done, by a version, by typing or by hand.
  const kept = keptSourceRanges(state.segments);
  const gone = ed.silences.reduce((sum, s) => sum + s.end - s.start - kept.reduce((held, k) => held + Math.max(0, Math.min(s.end, k.end) - Math.max(s.start, k.start)), 0), 0);
  const at = loudestNow(state, loudest);
  const zoom = zoomOnLoudest(state, loudest);
  const lines = state.captions.lines.length;
  const { busy, text, failed, heardNothing } = captioning(ed.captionStatus);
  const making = canCaption(ed) && (busy || !(lines || heardNothing));
  const all = useRef<HTMLDivElement>(null);
  const hand = useHandOver(making, () => all.current?.querySelector<HTMLElement>('.f-caps'));
  const cutQuiet = () => { if (ed.handleZap()) setAsk(true); };
  // The button that was pressed goes once the gaps do, so the keyboard moves to the next fix.
  const quietHand = useHandOver(`${quiet >= 0.1}${ask}`, () => all.current?.querySelector<HTMLElement>('button'));
  const keep = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (ask) keep.current?.focus({ preventScroll: true }); }, [ask]);
  return (
    <>
      <h2 className="found" tabIndex={-1}>Worth doing to this clip</h2>
      <div className="f-caps-news"><CaptionNews status={ed.captionStatus} /></div>
      <div ref={all}>
        {!ed.sourceAudio ? null : quiet >= 0.1 ? (
          <button type="button" className="fix" onClick={cutQuiet} {...quietHand}><SuIcon name="cut" /><span><b>Cut {count} quiet {count === 1 ? 'gap' : 'gaps'}</b>Takes out {quiet.toFixed(1)} s where it’s quiet</span><em className="do">Cut</em></button>
        ) : (
          <div className="fix"><SuIcon name="cut" /><span><b>{ed.zapPair || gone >= 0.1 ? 'The quiet gaps are cut' : 'No quiet gaps'}</b>{ed.zapPair ? 'Each one is under Cut out, to put back' : gone >= 0.1 ? `${gone.toFixed(1)} s taken out` : 'Nothing drags'}</span></div>
        )}
        {ask && ed.zapQuestion ? (
          <div className="ask" role="group" aria-label="Cut the quiet?" {...quietHand}>
            <p>That takes out {ed.zapQuestion.cut.toFixed(1)} of {ed.zapQuestion.total.toFixed(1)} seconds.</p>
            <div className="row">
              <button type="button" className="sec" onClick={() => { ed.handleZapCut(); setAsk(false); }}>Cut it</button>
              <button ref={keep} type="button" className="su-tb" onClick={() => { ed.handleZapKeep(); setAsk(false); }}>Keep it</button>
            </div>
          </div>
        ) : null}
        {at === null && !zoom ? null : <Switch icon="zoom" title="Zoom on the loudest moment" note={at === null ? 'It was cut out' : `At ${stageClock(at)}`} on={Boolean(zoom)} disabled={at === null}
          onChange={(on) => change(on ? 'Zoomed on the loudest moment' : 'Zoom removed', withLoudZoom(state, loudest, on))} />}
        {making ? (
          <button type="button" className="fix f-make" onClick={ed.autoCaptions} {...hand}><SuIcon name="cap" /><span><b>{busy ? 'Making captions' : 'Make captions'}</b>{busy ? `${text?.replace(/%$/, '%.')} Cutting the clip now stops this.` : failed ? <span className="bad">{text}</span> : 'From what’s said, in English'}</span><em className="do">{busy ? 'Stop' : 'Make'}</em></button>
        ) : lines ? (
          <Switch className="f-caps" icon="cap" title="Show the captions" note={`${lines} ${lines === 1 ? 'line' : 'lines'}`} on={state.captions.enabled}
            onChange={(on) => change(on ? 'Captions on' : 'Captions off', { ...state, captions: { ...state.captions, enabled: on } })} />
        ) : (
          <button type="button" className="fix f-caps" onClick={() => openTool('captions')}><SuIcon name="cap" /><span><b>Add captions</b>{heardNothing ? `${text} ` : ''}Type them or bring a subtitle file</span><SuIcon name="chev" size={16} /></button>
        )}
        {ed.sourceAudio || state.audio.music || state.audio.sfxCues.length ? <Switch icon="sound" title="Even out the loudness" note="So it plays about as loud as other posts" on={state.audio.normalize}
          onChange={(normalize) => change(normalize ? 'Loudness evened out' : 'Loudness as recorded', { ...state, audio: { ...state.audio, normalize } })} /> : null}
      </div>
    </>
  );
}

/** The words keep their places in the line when its ends move. */
const retimeLine = (line: CaptionLine, start: number, end: number): CaptionLine => {
  const by = (end - start) / Math.max(0.01, line.end - line.start);
  const at = (t: number) => start + (t - line.start) * by;
  return { ...line, start, end, words: line.words?.map((w) => ({ ...w, start: at(w.start), end: at(w.end) })) };
};

/** One button for everything Tiltup can prove the clip needs. */
function ReadyButton({ ed, change, loudest }: { ed: Editor; change: Change; loudest: number | null }) {
  const { state } = ed;
  const ready = useMemo(() => makeReady(state, { silences: ed.silences, loudest }), [state, ed.silences, loudest]);
  // Said about one edit, so any change takes it away.
  const [told, setTold] = useState<{ about: QuickEditorState; text: string } | null>(null);
  const said = useMemo(() => (told && same(told.about, state) ? told.text : ''), [told, state]);
  // The button goes when it is done, so the keyboard moves to what it did.
  const news = useRef<HTMLParagraphElement>(null);
  useEffect(() => { if (told) news.current?.focus(); }, [told]);
  if (!ready.done.length && !said) return null;
  return (
    <div className="r-ready">
      {ready.done.length ? (
        <>
          <button type="button" className="sec wide" onClick={() => {
            change(inOne(ready.done), ready.state);
            setTold({ about: ready.state, text: `Done: ${inOne(ready.done)}. ${ready.left.join(' ')}` });
          }}><SuIcon name="wand" size={17} />Make it ready</button>
          <p>{inOne(ready.done.map(willDo))}.</p>
        </>
      ) : null}
      <p role="status" ref={news} tabIndex={-1}>{said}</p>
    </div>
  );
}

/** Three it can do on this clip, for when it couldn’t follow what was typed. */
const tries = ({ state, deadAir }: Editor): [label: string, words: string][] => ([
  ...(deadAir.seconds >= 0.1 ? [['Cut the quiet', 'cut the quiet']] : []),
  ...(state.captions.lines.length ? [['Bigger captions', 'bigger captions']] : []),
  ['Black and white', 'black and white'], ['Fill the screen', 'fill the screen'], ['Add a warm look', 'add a warm look'],
] as [string, string][]).slice(0, 3);

function SayBox({ ed, change, loudest, hidden, asked, ways, onMarks }: { asked: Props['asked']; /** The parts a question is about, for the timeline. */ onMarks: (marks: readonly SilenceRegion[]) => void; ed: Editor; change: Change; loudest: number | null; hidden: boolean; ways: Ways }) {
  const [text, setText] = useState('');
  // About one edit too: "nothing was cut" can't stay up once something is.
  const [told, setSaid] = useState<{ about: QuickEditorState; lines: string[]; next?: Next[]; ask?: Question } | null>(null);
  const said = useMemo(() => (told && same(told.about, ed.state) ? told : null), [told, ed.state]);
  const now = useRef(ways);
  now.current = ways;
  const marks = hidden ? undefined : said?.ask?.marks;
  useEffect(() => { onMarks(marks ?? NO_MARKS); }, [marks, onMarks]);
  const reply = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLInputElement>(null);
  useEffect(() => { if (said) reply.current?.scrollIntoView({ block: 'nearest' }); }, [said]);
  // The button goes grey once the box is empty, so the answer takes its focus.
  const send = (event: FormEvent) => { event.preventDefault(); carryOut(text); requestAnimationFrame(settle); };
  const heard = useRef(asked?.n ?? 0);
  useEffect(() => {
    if (!asked || asked.n === heard.current) return;
    heard.current = asked.n;
    setText(asked.words);
    carryOut(asked.words);
  }, [asked]); // eslint-disable-line react-hooks/exhaustive-deps
  // A pressed button is gone once it has been, so the answer takes the focus. Somebody typing keeps the box.
  const settle = () => { if (document.activeElement !== box.current) reply.current?.focus(); };
  const leave = () => { setText(''); setSaid({ about: ed.state, lines: [LEFT] }); settle(); };
  // The edit has moved on since this answer was made, so it goes by how things are now.
  const undo = () => { const { line, about } = follow('undo', false, now.current); setSaid({ about: about ?? now.current.ed.state, lines: line ? [line] : [] }); reply.current?.focus(); };
  const carryOut = (words: string, sure = false, at = ed.playhead.get()) => {
    if (!words.trim()) return;
    const say = (typed: string, yes = false) => doWhatISay(typed, ed.state, ed.wall, ed.sourceAspect, { silences: ed.silences, loudest }, at, yes);
    const short = sure ? null : answered(said?.ask, words, at, say);
    if (short === 'no') { leave(); return; }
    if (short && 'text' in short) { carryOut(short.text, short.sure, said!.ask!.at); return; }
    const answer = short ? { ...short.again, state: ed.state } : say(words, sure);
    const did = answer.done.length > 0;
    // What the last request did is old news beside the answer to this one.
    if (did) change(inOne(answer.done), answer.state);
    else ed.setApplied(null);
    const { line, next, about } = follow(answer.act, did, ways);
    const ask = question(answer, at);
    setSaid({
      ask, about: did ? answer.state : about ?? ed.state, lines: [...(did ? [`Done: ${inOne(answer.done)}.`] : []), ...answer.missed, ...(line ? [line] : [])],
      next: ask ? answers(ask, (text, yes, then) => { carryOut(text, yes, then); settle(); }, leave) : answer.missed.some((m) => m.startsWith('I couldn’t match')) ? tries(ed).map(([label, words]) => ({ label, icon: 'wand' as const, soft: true as const, run: () => { carryOut(words); settle(); } })) : [...(next ? [next] : []), ...(did ? [{ label: 'Undo', icon: 'undo' as const, run: undo, soft: true as const }] : [])],
    });
    if (!answer.missed.length || example(ask)) setText('');
    // Typing again replaces what it wasn’t sure about.
    else if (ask && document.activeElement === box.current) box.current?.select();
  };
  return (
    <form className="say" onSubmit={send} hidden={hidden}>
      <div className="reply" id="ed-heard" role="status" ref={reply} tabIndex={-1} data-ask={said?.ask ? true : undefined} data-undo={said?.next?.some((n) => n.label === 'Undo') || undefined}>
        {said ? <Answer lines={said.lines} next={said.next} /> : null}
      </div>
      <label htmlFor="ed-say">{said?.ask ? 'Your answer, or something else to change' : 'Say what to change'}</label>
      <div className="ask-box">
        <input ref={box} id="ed-say" type="text" maxLength={400} value={text} autoComplete="off" aria-describedby={said?.ask ? 'ed-heard' : undefined} placeholder={example(said?.ask) ?? (onPhone() ? 'Say a change: add a warm look' : 'Add a warm look')} onChange={(e) => setText(e.target.value)} />
        <button type="submit" className="sec sm" disabled={!text.trim()}>Do it</button>
      </div>
    </form>
  );
}

const NO_MARKS: readonly SilenceRegion[] = [];

/** One column, with the tools and the fixes in a sheet over the picture. */
const onPhone = () => window.innerWidth <= 720;

export default function EditorPlace({ ed, on, again, change, loudest, tool, setTool, sheet, setSheet, picked, setPicked, onRemovePicked, look, setLook, onClips, onFinish, finishing, feed, asked, ways }: Props) {
  const { state } = ed;
  const [orig, setOrig] = useState(false);
  /** Where there is no room for the original beside the picture, it goes over it. */
  const [peek, setPeek] = useState(false);
  const [covered, setCovered] = useState(false);
  const [buttons, setButtons] = useState(true);
  const { width, height } = getOutputDimensions(state.aspect);
  // The original stays open until Done, so a box can be dragged more than once. Another layout, or none with a box, ends it.
  const missing = ed.missingBoxes.length > 0;
  const [fitting, setFitting] = useState(missing);
  const waiting = missing || fitting;
  const layout = useRef(state.layoutMode);
  useEffect(() => {
    if (missing) setFitting(true);
    else if (layout.current !== state.layoutMode) setFitting(false);
    layout.current = state.layoutMode;
  }, [missing, state.layoutMode]);
  // What was just picked is at the top of this column, so show the top.
  const right = useRef<HTMLElement>(null);
  useEffect(() => { if (picked) right.current?.scrollTo({ top: 0 }); }, [picked, sheet]);
  const place = useRef<HTMLDivElement>(null);
  /** Once the page has settled: moves the focus only when what had it is gone or covered. */
  const refocus = useCallback((find: () => HTMLElement | null | undefined) => requestAnimationFrame(() => {
    const now = document.activeElement;
    if ((now && now !== document.body && now.checkVisibility()) || document.querySelector('dialog[open]')) return;
    const to = find();
    (to?.checkVisibility() ? to : right.current?.checkVisibility() ? right.current : place.current?.querySelector<HTMLElement>('.rail button[data-tool="on"]'))?.focus({ preventScroll: true });
  }), []);
  const onLane = (kind: PickedRef['kind']) => Array.from(place.current?.querySelectorAll<HTMLElement>(`.tl [data-id]${kind === 'clip' ? '.qe-clip' : `[data-kind="${kind}"]`}`) ?? []);
  const itemOf = (el: HTMLElement | undefined) => (el?.matches('.qe-clip') ? el.querySelector<HTMLElement>('.qe-segment-chip') : el);
  // Done, Remove and the Delete key all end here: back to what was picked, or to its neighbour once it's gone.
  const last = useRef<{ ref: PickedRef; at: number } | null>(null);
  useEffect(() => {
    const was = last.current;
    last.current = picked && { ref: picked, at: onLane(picked.kind).findIndex((el) => el.dataset.id === picked.id) };
    if (picked || !was) return;
    refocus(() => {
      const left = onLane(was.ref.kind);
      return itemOf(left.find((el) => el.dataset.id === was.ref.id) ?? left[Math.min(Math.max(0, was.at), left.length - 1)] ?? onLane('clip')[0]);
    });
  }, [picked, refocus]);
  // A phone's sheet covers what was pressed to open it. The focus goes in with it, and back out after.
  const opener = useRef<PickedRef | null>(null);
  useEffect(() => { if (sheet === 'right' && picked) opener.current = picked; }, [sheet, picked]);
  useEffect(() => {
    if (!on || !onPhone()) return;
    const from = opener.current;
    if (!sheet) opener.current = null;
    refocus(() => (sheet ? place.current?.querySelector<HTMLElement>(sheet === 'panel' ? '.panel' : '.right') : from && itemOf(onLane(from.kind).find((el) => el.dataset.id === from.id))));
  }, [sheet, on]); // Only when the sheet itself comes or goes.
  // The boxes are placed on the picture, so a sheet can't be over it.
  const placing = useRef(waiting);
  useEffect(() => {
    if (waiting) setSheet(null);
    // Done went with the boxes: on to the tools, not back to the top of the page.
    else if (placing.current) refocus(() => null);
    placing.current = waiting;
  }, [waiting, setSheet, refocus]);

  // What was just added plays once and comes back, so it can be seen without looking for it.
  const once = useRef<{ from: number; to: number } | null>(null);
  const { isPlaying, playhead, setIsPlaying, handleSeek } = ed;
  const playOnce = (from: number, to: number) => {
    if (prefersReducedMotion() || to <= from) return;
    once.current = { from, to };
    handleSeek(from);
    setIsPlaying(true);
  };
  useEffect(() => {
    if (!isPlaying) { once.current = null; return; }
    return playhead.subscribe((t) => {
      const span = once.current;
      if (!span || t < span.to) return;
      once.current = null;
      // Somewhere else by now means the person moved on, so it keeps playing for them.
      if (t > span.to + 0.6) return;
      setIsPlaying(false);
      handleSeek(span.from);
    });
  }, [isPlaying, playhead, setIsPlaying, handleSeek]);
  const [marks, setMarks] = useState<readonly SilenceRegion[]>(NO_MARKS);
  const studio = useMemo(() => ({
    marks,
    sourceUrl: ed.sourceUrl, picked,
    noSound: ed.sourceSound?.kind === 'none' ? 'No sound in this clip' : ed.sourceSound?.kind === 'failed' ? `${WHO} couldn’t read the sound` : 'Reading the sound…',
    onPick: (ref: PickedRef) => {
      // The bar changes for it and nothing covers the picture. A second press lets go of it.
      setPicked(picked?.id === ref.id ? null : ref);
      setSheet(null);
    },
    onRow: (row: TimelineRow) => {
      if (row === 'video') {
        const now = ed.playhead.get();
        const spans = segmentOutputSpans(state);
        const at = state.segments[Math.max(0, spans.findIndex((s) => now < s.end))];
        if (at) { setPicked({ kind: 'clip', id: at.id }); setSheet(null); }
        return;
      }
      setTool(row === 'overlays' ? 'layout' : row === 'audio' ? 'sound' : row);
      setSheet('panel');
    },
    onType: (text: string) => {
      const made = typedCaption(state, ed.playhead.get(), text);
      change('Caption added', made.state);
      setPicked({ kind: 'caption', id: made.id });
      setSheet(null);
      // The row it was typed in is gone, so the caption itself takes the focus.
      requestAnimationFrame(() => document.querySelector<HTMLElement>('.tl .qe-item[data-kind="caption"]')?.focus());
    },
    onCutGap: (gap: { start: number; end: number }) => ed.commit((prev) => cutOutputRange(prev, gap.start, gap.end)),
  }), [ed.sourceUrl, ed.commit, ed.sourceSound, ed.playhead, state, change, picked, setPicked, setSheet, setTool, marks]);

  const next = useMemo(() => (picked?.kind === 'caption' ? nextCaption(state, state.captions.lines.find((l) => l.id === picked.id)?.end ?? 0) : null), [state, picked]);
  const addNext = next && (() => {
    change('Caption added', next.state);
    setPicked({ kind: 'caption', id: next.id });
    ed.handleSeek(next.state.captions.lines.find((l) => l.id === next.id)!.start);
    requestAnimationFrame(() => right.current?.querySelector<HTMLElement>('.insp textarea')?.focus());
  });

  const editWords = () => {
    if (onPhone()) setSheet('right');
    requestAnimationFrame(() => right.current?.querySelector<HTMLElement>('.insp textarea')?.focus());
  };

  if (!ed.sourceFile) return null;
  const showOrig = orig || waiting;
  const pick = (id: Tool) => {
    setSheet(sheet === 'panel' && tool === id ? null : 'panel');
    setTool(id);
  };
  const shut = (title: string) => <div className="shut"><h2>{title}</h2><button type="button" className="su-ib" aria-label="Close" onClick={() => setSheet(null)}><SuIcon name="x" /></button></div>;
  const toolName = TOOLS.find(([id]) => id === tool)![1];
  // Without room for both, the tool is put away behind Finish.
  const away = Boolean(finishing) && window.innerWidth <= 1000;
  return (
    <div className="place ed" ref={place} hidden={!on} data-finish={finishing ? '' : undefined} data-sheet={finishing ? 'right' : sheet ?? (waiting ? 'placing' : undefined)} {...heldWhile(ed.checking)}>
      <h1 className="sr-only">Editor</h1>
      <section className="panel" aria-label={toolName} key={tool} tabIndex={-1}>
        {shut(toolName)}
        {tool === 'layout' ? <LayoutTool ed={ed} /> : null}
        {tool === 'looks' ? <LooksTool ed={ed} change={change} id={look} setId={setLook} onDone={() => setSheet(null)} /> : null}
        {tool === 'captions' ? <CaptionsTool ed={ed} change={change} onEdit={(id) => { setPicked({ kind: 'caption', id }); setSheet('right'); }} /> : null}
        {tool === 'effects' ? <EffectsTool ed={ed} change={change} onAdded={(id, from, to) => { if (id) { setPicked({ kind: 'effect', id }); setSheet(null); } playOnce(from, to); }} /> : null}
        {tool === 'sound' ? <SoundTool ed={ed} change={change} onEdit={(id) => { setPicked({ kind: 'sfx', id }); setSheet('right'); }} /> : null}
        {tool === 'color' ? <ColorTool ed={ed} change={change} /> : null}
      </section>

      <section className="stage" aria-label="Your clip">
        <div className="sbar">
          <button type="button" className="su-tb only-wide" aria-pressed={showOrig} disabled={waiting} onClick={() => setOrig(!orig)}><SuIcon name="eye" size={17} />{showOrig ? 'Hide original' : 'Show original'}</button>
          {waiting ? null : <Peek on={peek} setOn={setPeek} className="su-tb only-tight" />}
          {state.aspect !== '9:16' ? null : finishing ? (
            <button type="button" className="su-tb" aria-pressed={buttons} aria-label={buttons ? 'Hide the app’s buttons' : 'Show the app’s buttons'} onClick={() => setButtons(!buttons)}><SuIcon name="cover" size={17} /><span className="not-phone">{buttons ? 'Hide the app’s buttons' : 'Show the app’s buttons'}</span><span className="on-phone">Buttons</span></button>
          ) : (
            <button type="button" className="su-tb" aria-pressed={covered} aria-label={covered ? 'Hide covered areas' : 'Show covered areas'} onClick={() => setCovered(!covered)}><SuIcon name="cover" size={17} /><span className="not-phone">{covered ? 'Hide covered areas' : 'Show covered areas'}</span><span className="on-phone">Covered</span></button>
          )}
          {/* On a phone the timeline has its own Play. This one is for when a sheet, or the bottom of the screen, covers it. */}
          <button type="button" className={`su-tb only-m${sheet || finishing ? '' : ' only-side'}`} onClick={ed.togglePlay}><SuIcon name={ed.isPlaying ? 'pause' : 'play'} size={17} />{ed.isPlaying ? 'Pause' : 'Play'}</button>
        </div>
        <div className={`views${showOrig ? '' : ' solo'}${state.aspect === '9:16' ? '' : ' flat'}`} style={{ '--ar': `${width / height}` } as CSSProperties}>
          {showOrig ? <Original ed={ed} on={on} fitting={waiting} onDone={() => setFitting(false)} onLayouts={() => { setTool('layout'); setSheet('panel'); }} /> : null}
          <div className="tall">
            <div>
              <canvas ref={ed.previewCanvasRef} role="img" aria-label="Your edit" />
              <MovePicture state={state} sourceAspect={ed.sourceAspect} playing={ed.isPlaying} onStart={() => { ed.beginChange(); ed.setIsPlaying(false); }} onTap={ed.togglePlay}
                onMove={(place, live) => (live ? ed.replace(place) : ed.tweak('move-picture', place))} />
              {state.aspect !== '9:16' ? null : finishing ? buttons ? <FeedOver {...feed} /> : null : covered ? <span className="bands">{GUIDE_BANDS.map((b) => (
                <span key={b.name} className="band" style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }} />
              ))}</span> : null}
              {ed.issue && !ed.isPlaying ? (
                <div className="flag" role="status">
                  <span>{ed.issue.what} may sit under an app’s {ed.issue.band}.</span>
                  <button type="button" className="sec sm" onClick={() => change('Moved clear of the apps’ buttons', clearOfButtons(state))}>Move it in</button>
                </div>
              ) : null}
            </div>
            {peek && !waiting ? <div className="tk-orig only-tight"><SourceView ed={ed} on={on} label="The original, at the same moment" /></div> : null}
          </div>
        </div>
      </section>

      <aside className={`right${picked || finishing ? ' has' : ''}`} ref={right} tabIndex={-1} aria-label={finishing ? 'Finish' : picked ? 'What’s picked' : 'Fixes'}>
        {finishing || shut(picked ? 'What’s picked' : 'Fixes')}
        {picked ? <Picked ed={ed} picked={picked} onRemove={onRemovePicked} onClose={() => setPicked(null)} onNextCaption={addNext} onStyle={() => { setTool('captions'); setSheet('panel'); }} /> : null}
        {/* Kept while something is picked, so what was typed and answered is still there after. */}
        <div className="r-all" hidden={Boolean(picked || finishing)}>
        <Found ed={ed} change={change} loudest={loudest} openTool={(id) => { setTool(id); setSheet('panel'); }} />
        <ReadyButton ed={ed} change={change} loudest={loudest} />
        <button type="button" className="sec wide" onClick={again.run}><SuIcon name="copy" size={17} />{again.label}</button>
        <CutOut ed={ed} change={change} />
        <details className="more">
          <summary>Start and end by the second<SuIcon name="chev" size={16} /></summary>
          <form className="insp" onSubmit={(e) => { e.preventDefault(); ed.handleApplyTrim(); }}>
            <div className="row">
              <label className="grow">Start, s<input type="text" inputMode="decimal" value={ed.trimStartInput} onChange={(e) => ed.setTrimStartInput(e.target.value)} /></label>
              <label className="grow">End, s<input type="text" inputMode="decimal" value={ed.trimEndInput} onChange={(e) => ed.setTrimEndInput(e.target.value)} /></label>
            </div>
            <button type="submit" className="sec">Trim to these</button>
          </form>
          <p className="quiet">To change one part’s speed, sound or ends, press it on the timeline.</p>
        </details>
        {ed.sourceAudio ? (
          <details className="more">
            <summary>What counts as quiet<SuIcon name="chev" size={16} /></summary>
            <p className="quiet">Turn it up to cut more of the soft parts, like breathing or a game’s hum.</p>
            <Fader label="How much counts as quiet" value={ed.effectiveSilenceDb + 60} min={0} max={40} step={1} unit="" onChange={(v) => ed.setSilenceDb(v - 60)} />
            <Fader label="Space left around words" value={ed.silencePadMs / 1000} min={0} max={0.3} step={0.01} unit=" s" onChange={(v) => ed.setSilencePadMs(Math.round(v * 1000))} />
          </details>
        ) : null}
        </div>
        <SayBox ed={ed} onMarks={setMarks} change={change} loudest={loudest} hidden={Boolean(picked || finishing)} asked={asked} ways={{ ...ways, ed, tool: (id) => { setTool(id); setSheet('panel'); } }} />
      </aside>

      <div className="tl">
        <EditorTimeline
          playhead={ed.playhead} state={state} waveformBars={ed.sourceAudio ? ed.waveformBars : NO_BARS} silences={ed.silences} beats={ed.beats} isPlaying={ed.isPlaying}
          canAddHook={Boolean(ed.sourceAudio)} silenceDb={ed.effectiveSilenceDb} silencePadMs={ed.silencePadMs}
          onSilenceDb={ed.setSilenceDb} onSilencePadMs={ed.setSilencePadMs} onTogglePlay={ed.togglePlay} onSeek={ed.handleSeek}
          onSplit={ed.handleSplit} onDelete={onRemovePicked} onCutSilences={ed.handleCutSilences}
          onAddHook={ed.handleAddHook} onRemoveHook={ed.handleRemoveHook} commit={ed.commit} replace={ed.replace} beginChange={ed.beginChange} studio={studio}
        />
      </div>
      {/* On a phone a tool's sheet is open over the lanes, so the tools stay to change it with. */}
      <EditorBar ed={ed} change={change} held={sheet === 'panel' && onPhone() ? null : picked} onDone={() => { setPicked(null); setSheet(null); }} onRemove={() => { onRemovePicked(); setSheet(null); }}
        more={sheet === 'right'} onMore={() => setSheet(sheet === 'right' ? null : 'right')} onWords={editWords} onClips={onClips} onFinish={onFinish} finishing={Boolean(finishing)}>
        <nav className="rail" aria-label="Tools">
          {TOOLS.map(([id, name, icon]) => (
            <button key={id} type="button" className="su-tb" data-tool={tool === id && !away ? 'on' : undefined} aria-pressed={tool === id && !away} onClick={() => pick(id)}><SuIcon name={icon} size={17} />{name}</button>
          ))}
          <button type="button" className="su-tb r-split" title="Split at the playhead (S)" onClick={ed.handleSplit}><SuIcon name="split" size={17} />Split</button>
          <button type="button" className="su-tb r-fixes" aria-pressed={sheet === 'right'} onClick={() => setSheet(sheet === 'right' ? null : 'right')}><SuIcon name="wand" size={17} />Fixes</button>
        </nav>
      </EditorBar>
    </div>
  );
}
