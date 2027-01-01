import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { SPEEDS, speedLabel, type PickedRef } from '../features/quickEditor/EditorTimeline';
import { playPreviewSfx } from '../features/quickEditor/audioEngine';
import { soundSeconds } from '../features/quickEditor/fx/sounds';
import { SFX_LABELS, effectName } from '../features/quickEditor/labels';
import {
  isHookSegment, moveItemTo, moveSegment, retimeSegments, segmentOutputSpans, setSegmentMuted, setSegmentSpeed, shownItemStart, totalOutputDuration, updateSegment,
  type QuickEditorState,
} from '../features/quickEditor/model';
import { stageClock } from '../features/quickEditor/stageFrame';
import type { Editor } from '../pages/QuickEditor';
import { SuIcon, type IconName } from './icons';
import type { Change } from './parts';
import { SHORTCUTS } from './shortcuts';

type Mode = 'main' | 'speed' | 'move';

/** When a part plays in the video that is saved, and which seconds of the clip it shows. After a cut those are different times. */
export function partTimes(state: QuickEditorState, at: number): string {
  const { start, end } = segmentOutputSpans(state)[at];
  const { sourceStart, sourceEnd } = state.segments[at];
  const plays = `Plays for ${(end - start).toFixed(1)} s, from ${stageClock(start)} to ${stageClock(end)}`;
  if (state.segments.length < 2 && sourceStart < 0.05 && sourceEnd > state.sourceDuration - 0.05 && Math.abs(end - sourceEnd) < 0.05) return `${plays}, the whole clip.`;
  return `${plays} in your video. It is ${stageClock(sourceStart)} to ${stageClock(sourceEnd)} of the original clip.`;
}

export type Join = { /** The part it leads into, which is the one that keeps the transition. */ id: string; /** Seconds into the saved video. */ at: number; name: string };
/** Where a transition can go, named by the parts it joins and when. */
export function joinsOf(state: QuickEditorState): Join[] {
  const spans = segmentOutputSpans(state);
  const hooks = state.segments.filter(isHookSegment).length;
  return state.segments.slice(1).map((part, i) => ({
    id: part.id, at: spans[i + 1].start,
    name: `${isHookSegment(part) ? 'Inside the hook' : isHookSegment(state.segments[i]) ? 'Hook and part 1' : `Parts ${i + 1 - hooks} and ${i + 2 - hooks}`}, ${stageClock(spans[i + 1].start)}`,
  }));
}
/** The one that was picked, else the one nearest the playhead. */
export function joinToUse(state: QuickEditorState, now: number): Join | null {
  const all = joinsOf(state);
  return all.find((j) => j.id === state.selectedSegmentId) ?? all.reduce<Join | null>((best, j) => (best && Math.abs(best.at - now) <= Math.abs(j.at - now) ? best : j), null);
}

/** What the held thing is called, and what is worth knowing about it. */
export function heldWords(state: QuickEditorState, held: PickedRef): { name: string; about: string } | null {
  const long = (seconds: number) => `${seconds.toFixed(1)} s`;
  if (held.kind === 'clip') {
    const at = state.segments.findIndex((s) => s.id === held.id);
    if (at < 0) return null;
    const hooks = state.segments.filter(isHookSegment).length;
    const span = segmentOutputSpans(state)[at];
    const name = isHookSegment(state.segments[at]) ? 'Opening hook' : state.segments.length - hooks > 1 ? `Part ${at + 1 - hooks} of ${state.segments.length - hooks}` : 'Whole clip';
    return { name, about: long(span.end - span.start) };
  }
  const start = shownItemStart(state, held);
  if (start === null) return null;
  const end = held.kind === 'effect' ? start + (state.effects.find((e) => e.id === held.id)?.duration ?? 0)
    : (held.kind === 'caption' ? state.captions.lines : held.kind === 'sticker' ? state.stickers : []).find((x) => x.id === held.id)?.end ?? start;
  const about = `At ${stageClock(start)}${end > totalOutputDuration(state) + 0.05 ? ', runs past the end' : ''}`;
  if (held.kind === 'effect') return { name: effectName(state.effects.find((e) => e.id === held.id)!), about };
  if (held.kind === 'caption') return { name: state.captions.lines.find((l) => l.id === held.id)!.text.trim() || 'Caption', about };
  if (held.kind === 'sfx') return { name: SFX_LABELS[state.audio.sfxCues.find((c) => c.id === held.id)!.kind], about };
  return { name: 'Sticker', about };
}

function Do({ id, icon, name, label, title, on, off, tell, onClick }: { id: string; icon: IconName; name: ReactNode; label?: string; title?: string; on?: boolean; /** Why it can't be pressed now, said when it is pressed all the same. */ off?: string; tell?: (why: string) => void; onClick: () => void }) {
  // Kept in place and in reach of the keyboard at its limit, so the focus isn't lost part way.
  return <button type="button" className="su-tb" data-tool={id} aria-label={label} aria-pressed={on} title={off ?? title} aria-disabled={off ? true : undefined} onClick={() => { if (off) tell?.(off); else onClick(); }}><SuIcon name={icon} size={17} />{name}</button>;
}

type Props = {
  ed: Editor;
  change: Change;
  /** Null while the tools are wanted instead. */
  held: PickedRef | null;
  onDone: () => void;
  onRemove: () => void;
  /** Everything else about it, which a phone keeps out of the way until it's asked for. */
  more: boolean;
  onMore: () => void;
  onWords: () => void;
  onClips: () => void;
  onFinish: () => void;
  /** Finish is open beside the picture. */
  finishing: boolean;
  /** The tools, while nothing is held. */
  children: ReactNode;
};

function History({ ed }: { ed: Editor }) {
  return (
    <>
      <button type="button" className="su-ib" aria-label="Undo" title={`Undo (${SHORTCUTS.undo})`} aria-keyshortcuts="Control+Z Meta+Z" disabled={!ed.history.past.length} onClick={ed.undo}><SuIcon name="undo" size={18} /></button>
      <button type="button" className="su-ib" aria-label="Redo" title={`Redo (${SHORTCUTS.redo})`} aria-keyshortcuts="Control+Y Meta+Shift+Z" disabled={!ed.history.future.length} onClick={ed.redo}><SuIcon name="redo" size={18} /></button>
    </>
  );
}

/** The ends of the editor's bar, at the top of a phone, which leaves the bottom for the tools. */
export function EditorTop({ ed, onClips, onFind, onFinish, finishing }: { ed: Editor; onFind: () => void } & Pick<Props, 'onClips' | 'onFinish' | 'finishing'>) {
  return (
    <div className="te">
      <button type="button" className="su-tb te-clips" aria-label="Back to all clips" onClick={onClips}><SuIcon name="chev" size={20} /><span>Clips</span></button>
      <div className="te-mid"><History ed={ed} /><button type="button" className="su-ib" aria-label="Search or do anything" onClick={onFind}><SuIcon name="search" size={18} /></button></div>
      <button type="button" className="pri" aria-expanded={finishing} onClick={onFinish}>Finish</button>
    </div>
  );
}

/** The editor's one bar. The way out, Undo and Finish never move; the middle is for whatever is held. */
export function EditorBar({ ed, change, held, onDone, onRemove, more, onMore, onWords, onClips, onFinish, finishing, children }: Props) {
  const { state } = ed;
  const [mode, setMode] = useState<Mode>('main');
  const [note, setNote] = useState('');
  const root = useRef<HTMLDivElement>(null);
  const words = held && heldWords(state, held);
  const at: Mode = words ? mode : 'main';
  const id = words ? held.id : null;
  // Something else held starts from its own first row.
  const was = useRef(id);
  if (was.current !== id) { was.current = id; if (mode !== 'main') setMode('main'); if (note) setNote(''); }
  useEffect(() => { setNote(''); }, [state, at]);

  // Into the row that just opened, and back out to the button that opened it.
  const from = useRef<Mode | null>(null);
  const to = (next: Mode) => { from.current = at; setMode(next); };
  useLayoutEffect(() => {
    const left = from.current;
    from.current = null;
    if (left) root.current?.querySelector<HTMLElement>(at === 'main' ? `[data-tool="${left}"]` : '.eb-held button')?.focus({ preventScroll: true });
  }, [at]);
  const out = useRef(() => {});
  out.current = () => (at === 'main' ? onDone() : to('main'));
  useEffect(() => {
    if (!id) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]') || !root.current?.checkVisibility()
        || (e.target as HTMLElement | null)?.closest?.('input:not([type=range], [type=checkbox]), textarea, select')) return;
      e.preventDefault();
      out.current();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [id]);

  const part = held?.kind === 'clip' ? state.segments.find((s) => s.id === held.id) ?? null : null;
  const cue = held?.kind === 'sfx' ? state.audio.sfxCues.find((c) => c.id === held.id) : undefined;
  const hooks = state.segments.filter(isHookSegment).length;
  const place = part ? state.segments.indexOf(part) : -1;
  const reorder = (by: number) => ed.commit((prev) => retimeSegments(prev, moveSegment(prev.segments, held!.id, prev.segments.findIndex((s) => s.id === held!.id) + by)).state);
  const itemAt = held && held.kind !== 'clip' ? shownItemStart(state, held) : null;
  const end = totalOutputDuration(state);
  const sendTo = (seconds: number) => {
    if (!held || held.kind === 'clip') return;
    const next = moveItemTo(state, held, Math.min(Math.max(0, end - 0.1), Math.max(0, seconds)));
    if (next === state) return false;
    ed.commit(() => next);
    ed.handleSeek(shownItemStart(next, held) ?? seconds);
    return true;
  };
  const split = () => {
    const now = ed.playhead.get();
    const span = segmentOutputSpans(state)[place];
    // Only ever the part that is held: never the one next to it because the playhead is there.
    if (!span || now <= span.start + 0.05 || now >= span.end - 0.05) { setNote('Put the playhead inside it first'); return; }
    ed.handleSplit();
  };

  let middle: ReactNode = children;
  if (words && at === 'speed' && part) {
    middle = part.ramp ? (
      <button type="button" className="su-tb" onClick={() => ed.commit((prev) => retimeSegments(prev, updateSegment(prev.segments, part.id, { ramp: null })).state)}>Its speed changes as it plays. Make it even</button>
    ) : SPEEDS.map((speed) => (
      <button key={speed} type="button" className="su-tb eb-speed" aria-pressed={part.speed === speed} aria-label={`${speedLabel(speed)} speed`} onClick={() => ed.commit((prev) => retimeSegments(prev, setSegmentSpeed(prev.segments, part.id, speed)).state)}>{speedLabel(speed)}</button>
    ));
  } else if (words && at === 'move') {
    middle = part ? (
      <>
        <Do id="earlier" icon="back" name="Earlier" label="Play this part earlier" off={place <= hooks ? 'It plays first already' : undefined} tell={setNote} onClick={() => reorder(-1)} />
        <Do id="later" icon="next" name="Later" label="Play this part later" off={place >= state.segments.length - 1 ? 'It plays last already' : undefined} tell={setNote} onClick={() => reorder(1)} />
      </>
    ) : (
      <>
        <Do id="here" icon="down" name="To the playhead" title="Starts where the playhead is" onClick={() => { if (!sendTo(ed.playhead.get())) setNote('It’s there already'); }} />
        <Do id="earlier" icon="minus" name="Earlier" label="0.1 s earlier" off={itemAt !== null && itemAt < 0.01 ? 'It’s at the start already' : undefined} tell={setNote} onClick={() => sendTo((itemAt ?? 0) - 0.1)} />
        <Do id="later" icon="plus" name="Later" label="0.1 s later" off={itemAt !== null && itemAt >= end - 0.11 ? 'It’s at the end already' : undefined} tell={setNote} onClick={() => sendTo((itemAt ?? 0) + 0.1)} />
      </>
    );
  } else if (words && held) {
    const alone = state.segments.length < 2;
    middle = (
      <>
        {part ? <Do id="split" icon="split" name="Split" title="Split at the playhead (S)" onClick={split} /> : null}
        {part ? <Do id="speed" icon="clock" name={part.ramp ? 'Speed' : <><span className="not-phone">Speed</span> {speedLabel(part.speed)}</>} label={part.ramp ? 'Speed' : `Speed, ${speedLabel(part.speed)}`} title="Change its speed" onClick={() => to('speed')} /> : null}
        {part && ed.sourceSound?.kind !== 'none' ? <Do id="mute" icon="sound" name={part.muted ? 'Unmute' : 'Mute'} onClick={() => change(part.muted ? 'Sound back on' : 'Part muted', { ...state, segments: setSegmentMuted(state.segments, part.id, !part.muted) })} /> : null}
        {held.kind === 'caption' ? <Do id="words" icon="words" name="Words" title="Change the words" onClick={onWords} /> : null}
        {cue ? <Do id="hear" icon="play" name="Hear it" title={`Plays for ${soundSeconds(cue.kind).toFixed(1)} s`} onClick={() => void playPreviewSfx(cue.kind, cue.volume)} /> : null}
        {part && (isHookSegment(part) || state.segments.length - hooks < 2) ? null : <Do id="move" icon="move" name="Move" onClick={() => to('move')} />}
        <Do id="remove" icon="trash" name="Remove" title="Remove (Delete)" off={part && alone ? 'There would be nothing left' : undefined} tell={setNote} onClick={onRemove} />
        <Do id="more" icon="gear" name="More" title="Everything about it" on={more} onClick={onMore} />
      </>
    );
  }
  const title = at === 'speed' ? 'Speed' : at === 'move' ? 'Move' : words?.name;
  return (
    <div className="b-bar eb" data-mode={at} data-held={words ? held!.kind : undefined} ref={root} role="group" aria-label={words ? `For ${words.name}` : 'Edit'}>
      <div className="eb-side">
        <button type="button" className="su-tb eb-clips" aria-label="Back to all clips" title="Back to all clips" onClick={onClips}><SuIcon name="grid" size={18} /><span>Clips</span></button>
        <History ed={ed} />
      </div>
      {words ? (
        <div className="eb-held" key={`held${id}${at}`}>
          {at === 'main'
            ? <button type="button" className="su-ib" aria-label="Let go of it" title="Let go of it (Esc)" onClick={onDone}><SuIcon name="x" size={17} /></button>
            : <button type="button" className="su-ib b-back" aria-label="Back" title="Back (Esc)" onClick={() => to('main')}><SuIcon name="chev" size={18} /></button>}
          <p data-note={note ? '' : undefined}><b dir="auto">{title}</b><small role="status">{note || (at === 'main' ? words.about : `${words.name}, ${words.about.toLowerCase()}`)}</small></p>
        </div>
      ) : null}
      <div className="b-mid" key={words ? `mid${id}${at}` : 'tools'}>{middle}</div>
      <div className="b-end"><button type="button" className="pri" aria-expanded={finishing} onClick={onFinish}>Finish</button></div>
    </div>
  );
}
