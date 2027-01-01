import { memo, useEffect, useMemo, useRef } from 'react';
import type { CSSProperties } from 'react';
import type { StateUpdater } from './EditorTimeline';
import { keptSourceRanges, totalOutputDuration } from './model';
import type { QuickEditorState } from './model';
import { usePlayheadTime } from './playhead';
import type { PlayheadStore } from './playhead';
import { outputAtSource, sourceAt, stageClock, trimRange, withTrim } from './stageFrame';
import { singleKeysOn } from './singleKeys';
import { StageIcon } from './StageIcons';

import { mountFilmstrip } from './filmstrip';

type Props = {
  playhead: PlayheadStore;
  state: QuickEditorState;
  /** The clip's object URL: the filmstrip reads its own frames from it. */
  sourceUrl: string | null;
  isPlaying: boolean;
  onTogglePlay: () => void;
  ready: boolean;
  onRemove: () => void;
  onSplit: () => void;
  /** Opens the Pro timeline: lanes, exact trims, transitions and the rest. */
  onProTimeline: () => void;
  /** Seeks the preview to an output time and pauses. */
  onSeek: (t: number) => void;
  onPause: () => void;
  replace: (updater: StateUpdater) => void;
  beginChange: () => void;
};

const TICK_STEPS = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300, 600];

/** Labels at a round step, at most nine of them. */
function rulerMarks(duration: number): number[] {
  const step = TICK_STEPS.find((s) => duration / s <= 8) ?? duration;
  const marks: number[] = [];
  for (let t = 0; t <= duration + 1e-6; t += step) marks.push(Number(t.toFixed(3)));
  // A last label just short of the end can collide with its neighbour on
  // phones. Reserve the end for the actual duration, even for a VFR clip.
  while (marks.length > 1 && duration - marks[marks.length - 1] < step * .94) marks.pop();
  marks.push(duration);
  return marks;
}

function rulerLabel(t: number): string {
  const m = Math.floor(Math.round(t * 10) / 600);
  const s = Math.round((t - m * 60) * 10) / 10;
  return Number.isInteger(s) ? `${m}:${String(s).padStart(2, '0')}` : `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

/** The playhead as source time, in tenths: re-renders ten times a second at most. */
function SourceClock({ playhead, state }: { playhead: PlayheadStore; state: QuickEditorState }) {
  const t = usePlayheadTime(playhead, 0.1);
  return <span className="st-time">{stageClock(sourceAt(state, t))}</span>;
}

/**
 * Transport, ruler, filmstrip, trim handles and the caption lane. The track is
 * the source's own time: the trim handles set the kept span, cuts made elsewhere
 * show as gaps, and the playhead and captions are drawn where they play from.
 */
function StageTimeline({
  playhead,
  state,
  sourceUrl,
  isPlaying,
  onTogglePlay,
  ready,
  onRemove,
  onSplit,
  onProTimeline,
  onSeek,
  onPause,
  replace,
  beginChange,
}: Props) {
  const duration = Math.max(0.1, state.sourceDuration);
  const { start, end } = trimRange(state);
  const film = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (film.current && sourceUrl) return mountFilmstrip(film.current, sourceUrl);
  }, [sourceUrl]);
  const needleRef = useRef<HTMLDivElement | null>(null);
  const seekRef = useRef<HTMLInputElement | null>(null);
  const stateRef = useRef(state);
  stateRef.current = state;
  /** The edit as the trim gesture found it; every move in the gesture is measured from it. */
  const trimBase = useRef<{ state: QuickEditorState; open: boolean } | null>(null);

  // The needle and the seek slider follow the playhead without re-rendering the track.
  useEffect(() => {
    const place = (t: number) => {
      const source = sourceAt(stateRef.current, t);
      const share = Math.min(1, Math.max(0, source / duration));
      if (needleRef.current) needleRef.current.style.left = `${share * 100}%`;
      const seek = seekRef.current;
      if (seek && Number(seek.value) !== source) seek.value = String(source);
      seek?.setAttribute('aria-valuetext', stageClock(source));
    };
    place(playhead.get());
    return playhead.subscribe(place);
  }, [playhead, duration, state]);

  const marks = useMemo(() => rulerMarks(duration), [duration]);

  // Footage cut inside the kept span (by words, gaps or a split): drawn as gaps on the strip.
  const gaps = useMemo(() => {
    const kept = keptSourceRanges(state.segments).sort((a, b) => a.start - b.start);
    const out: Array<{ start: number; end: number }> = [];
    let cursor = start;
    for (const range of kept) {
      if (range.start > cursor + 0.02 && range.start < end) out.push({ start: cursor, end: Math.min(range.start, end) });
      cursor = Math.max(cursor, range.end);
    }
    return out;
  }, [state.segments, start, end]);

  // Each caption line where it plays from in the source.
  const chips = useMemo(() => {
    if (!state.captions.enabled) return [];
    return state.captions.lines
      .map((line) => {
        const from = sourceAt(state, line.start);
        const to = sourceAt(state, Math.max(line.start, line.end - 0.01));
        return { id: line.id, text: line.text, from, to: Math.max(from + 0.05, to) };
      })
      .filter((chip) => chip.text.trim() && chip.to > chip.from);
  }, [state]);

  const trimTo = (which: 'start' | 'end', value: number) => {
    onPause();
    const base = trimBase.current ?? { state: stateRef.current, open: false };
    trimBase.current = base;
    const range = trimRange(base.state);
    const next =
      which === 'start'
        ? withTrim(base.state, Math.min(value, range.end), range.end)
        : withTrim(base.state, range.start, Math.max(value, range.start));
    if (next === stateRef.current) return;
    // The gesture's one undo step opens with its first real change.
    if (!base.open) {
      beginChange();
      base.open = true;
    }
    replace(() => next);
    const edge = trimRange(next);
    // The preview shows the frame at the moved edge; the editor seeks it once the trim lands.
    const at = which === 'start' ? outputAtSource(next, edge.start) : Math.max(0, totalOutputDuration(next) - 0.04);
    playhead.set(at);
  };
  const endTrim = () => {
    trimBase.current = null;
  };

  const mark = (edge: 'start' | 'end') => {
    // Each key or button is a separate undo step. Never reuse a drag's baseline.
    endTrim();
    trimTo(edge, sourceAt(stateRef.current, playhead.get()));
    endTrim();
  };
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if (!ready || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.isComposing ||
          document.querySelector('dialog[open]')) return;
      const el = event.target as HTMLElement | null;
      if (el?.isContentEditable || (el !== seekRef.current && el?.closest('input, textarea, select, [role="textbox"], [role="slider"]'))) return;
      const key = event.key.toLowerCase();
      if (!singleKeysOn()) return;
      if (!['i', 'o', 's', ',', '.'].includes(key)) return;
      event.preventDefault();
      if (key === ',' || key === '.') onSeek(playhead.get() + (key === ',' ? -1 : 1) / state.fps);
      else if (!event.repeat) {
        if (key === 's') onSplit();
        else mark(key === 'i' ? 'start' : 'end');
      }
    };
    window.addEventListener('keydown', keys);
    return () => window.removeEventListener('keydown', keys);
  });

  const vars = {
    '--st-a': `${(start / duration) * 100}%`,
    '--st-b': `${(end / duration) * 100}%`,
  } as CSSProperties;
  const length = totalOutputDuration(state);

  return (
    <section className="st-timeline" aria-label="Trim and playback" {...(ready ? {} : { inert: '' })}>
      <div className="st-tools">
        <button type="button" className="st-start" aria-label="Jump to start" onClick={() => onSeek(0)}>
          <StageIcon name="start" />
        </button>
        <button
          type="button"
          className="st-play cd-play"
          aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
          aria-keyshortcuts="Space"
          onClick={onTogglePlay}
        >
          <StageIcon name={isPlaying ? 'pause' : 'play'} />
        </button>
        <SourceClock playhead={playhead} state={state} />
        <span className="st-full" data-unchanged={stageClock(length) === stageClock(duration)}>/&nbsp; {stageClock(duration)}</span>
        <div className="st-edits" role="group" aria-label="Edit at playhead">
          <button disabled={!ready} type="button" aria-label="Previous output frame" title="Previous output frame (,)" aria-keyshortcuts="," onClick={() => onSeek(playhead.get() - 1 / state.fps)}><StageIcon name="backFrame" /></button>
          <button disabled={!ready} type="button" aria-label="Next output frame" title="Next output frame (.)" aria-keyshortcuts="." onClick={() => onSeek(playhead.get() + 1 / state.fps)}><StageIcon name="nextFrame" /></button>
          <button disabled={!ready} type="button" aria-keyshortcuts="I" title="Trim start to playhead (I)" onClick={() => mark('start')}>Set in <kbd>I</kbd></button>
          <button disabled={!ready} type="button" aria-keyshortcuts="O" title="Trim end to playhead (O)" onClick={() => mark('end')}>Set out <kbd>O</kbd></button>
          <button disabled={!ready} type="button" aria-keyshortcuts="S" title="Split at playhead (S)" onClick={onSplit}><StageIcon name="scissors" />Split <kbd>S</kbd></button>
          {state.segments.length > 1 && <button type="button" disabled={!ready} onClick={onRemove} title="Remove the segment at the playhead and close the gap" aria-label="Remove segment at playhead">Remove</button>}
        </div>
        <span className="st-hint">{state.segments.length > 1 ? 'Remove closes the gap' : 'Drag either end to trim'}</span>
        <span className="st-length" aria-label={`Selection ${stageClock(length)}`}>
          <span className="st-length-label">Selection </span>{stageClock(length)}
        </span>
        <button
          type="button"
          className="st-quiet st-protl"
          aria-expanded={false}
          aria-keyshortcuts="P"
          title="Lanes, exact trims, transitions, speed, stickers, ducking and subtitle files"
          onClick={onProTimeline}
        >
          <StageIcon name="tools" />
          Pro timeline
        </button>
      </div>
      <div className="st-track" style={vars}>
        <div className="st-ruler" aria-hidden="true">
          {marks.map((t) => (
            <span key={t} style={{ left: `${(t / duration) * 100}%` }}>
              {rulerLabel(t)}
            </span>
          ))}
        </div>
        <canvas ref={film} className="st-film" aria-hidden="true" />
        <span className="st-film-note" aria-hidden="true" />
        {keptSourceRanges(state.segments).map(({start: at}, i) => at > start && at < end && (
          <span key={i} className="st-splice" aria-hidden="true" style={{ left: `${(at / duration) * 100}%` }} />
        ))}
        {gaps.map((gap) => (
          <span
            key={`${gap.start}-${gap.end}`}
            className="st-gap"
            aria-hidden="true"
            style={{ left: `${(gap.start / duration) * 100}%`, width: `${((gap.end - gap.start) / duration) * 100}%` }}
          />
        ))}
        {chips.length > 0 ? (
          <div className="st-caplane" aria-hidden="true">
            {chips.map((chip, i) => (
              <span
                key={chip.id}
                className="st-chip"
                style={{ left: `${(chip.from / duration) * 100}%`, width: `${((chip.to - chip.from) / duration) * 100}%` }}
              >
                {i === 0 ? <StageIcon name="cc" /> : null}
                {chip.text}
              </span>
            ))}
          </div>
        ) : null}
        <div className="st-trim">
          <input
            type="range"
            aria-label="Trim start"
            min={0}
            max={duration}
            step={0.05}
            value={start}
            aria-valuetext={stageClock(start)}
            onChange={(e) => trimTo('start', Number(e.target.value))}
            onPointerUp={endTrim}
            onPointerCancel={endTrim}
            onKeyUp={endTrim}
            onBlur={endTrim}
          />
          <input
            type="range"
            aria-label="Trim end"
            min={0}
            max={duration}
            step={0.05}
            value={end}
            aria-valuetext={stageClock(end)}
            onChange={(e) => trimTo('end', Number(e.target.value))}
            onPointerUp={endTrim}
            onPointerCancel={endTrim}
            onKeyUp={endTrim}
            onBlur={endTrim}
          />
        </div>
        <input
          ref={seekRef}
          type="range"
          className="st-seek"
          aria-label="Timeline playhead"
          min={0}
          max={duration}
          step={0.01}
          defaultValue={0}
          onChange={(e) => onSeek(outputAtSource(stateRef.current, Number(e.target.value)))}
        />
        <div ref={needleRef} className="st-needle" aria-hidden="true" />
      </div>
    </section>
  );
}

export default memo(StageTimeline);
