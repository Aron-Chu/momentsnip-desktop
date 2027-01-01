import { Fragment, memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { WorkspaceIcon } from '../../components/workspace/WorkspaceIcon';
import {
  clamp,
  getSortedFreezeEffects,
  isHookSegment,
  followFreezes,
  moveSegment,
  retimeSegments,
  outputTimeToSourceTime,
  segmentOutputSpans,
  setSegmentMuted,
  setSegmentSpeed,
  shiftTimelineItem,
  snapTime,
  sourceRangeToOutputRanges,
  sourceTimeToOutputTimes,
  timelineItemStart,
  totalOutputDuration,
  trimSegmentEdge,
  updateSegment,
} from './model';
import { gapBoxes, labelSpot } from './timelineGaps';
import type {
  QuickEditorState,
  SilenceRegion,
  SpeedRampId,
  TimelineItemRef,
  TransitionKind,
} from './model';
import { mountFilmstrip } from './filmstrip';
import { usePlayheadTime } from './playhead';
import type { PlayheadStore } from './playhead';
import { SPEED_RAMP_PRESETS, rampCurvePath } from './speedRamp';
import { SuIcon } from '../../studio/icons';
import { SFX_LABELS, TRANSITIONS, effectName } from './labels';
import { formatClock } from './timecode';
import { Fader } from './ui';

export type StateUpdater = (prev: QuickEditorState) => QuickEditorState;

type Props = {
  playhead: PlayheadStore;
  state: QuickEditorState;
  waveformBars: number[];
  /** Source-time silences, already padded. */
  silences: SilenceRegion[];
  /** Source-time sharp hits in the sound. */
  beats: number[];
  isPlaying: boolean;
  /** False when the clip has no sound to pick a hook from. */
  canAddHook: boolean;
  silenceDb: number;
  silencePadMs: number;
  onSilenceDb: (db: number) => void;
  onSilencePadMs: (ms: number) => void;
  onTogglePlay: () => void;
  onSeek: (outputTime: number) => void;
  onSplit: () => void;
  onDelete: () => void;
  onCutSilences: () => void;
  onAddHook: () => void;
  onRemoveHook: () => void;
  /** Pushes one undo step. */
  commit: (updater: StateUpdater) => void;
  /** Changes the present without an undo step (a drag after beginChange). */
  replace: (updater: StateUpdater) => void;
  /** Saves one undo step before a drag starts changing things. */
  beginChange: () => void;
  /** The Studio's shorter bar, stills on the clips and quiet gaps you can press. */
  studio?: StudioTimeline;
};

/** The rows of the timeline, by the name they carry in the page. */
export type TimelineRow = 'video' | 'captions' | 'effects' | 'overlays' | 'audio';

/** What can be picked: something on a lane, or a clip of the video itself. */
export type PickedRef = TimelineItemRef | { kind: 'clip'; id: string };

export type StudioTimeline = {
  sourceUrl: string | null;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  /** What the side panel is showing, if it is something on the timeline. */
  picked: PickedRef | null;
  onPick: (ref: PickedRef) => void;
  /** The name of a row was pressed. */
  onRow: (row: TimelineRow) => void;
  /** A caption typed into the empty captions row. */
  onType: (text: string) => void;
  /** Said on the sound lane when there is no waveform to draw. */
  noSound: string;
  /** Takes one quiet gap out, in output time. */
  onCutGap: (gap: SilenceRegion) => void;
  /** The parts of the video a typed request would change, while it waits for a yes. In output time. */
  marks: readonly SilenceRegion[];
};

const ROWS: ReadonlyArray<[TimelineRow, string, string]> = [
  ['video', 'Video', 'show this clip’s speed and trim'],
  ['captions', 'Captions', 'open captions'],
  ['effects', 'Effects', 'open effects'],
  ['overlays', 'Stickers', 'open stickers'],
  ['audio', 'Sound', 'open sound'],
];
const AUDIO_H = 52;
const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 2, 3];
const ZOOM_MAX = 8;
const TICK_STEPS = [0.1, 0.2, 0.5, 1, 2, 5, 10, 15, 30, 60, 120];
const TICK_MIN_PX = 64;
const SNAP_PX = 8;
const DRAG_SLOP_PX = 3;
const MIN_ITEM_PX = 10;

function speedLabel(speed: number): string {
  return `${Number(speed.toFixed(2))}x`;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function formatTick(t: number, step: number): string {
  if (step < 1) return formatClock(t);
  return `${Math.floor(t / 60)}:${String(Math.round(t % 60)).padStart(2, '0')}`;
}

/**
 * Follows one pointer from `e` until it lifts. `start` runs once the pointer
 * has really moved, so a plain click never saves an undo step.
 */
function startDrag(
  e: ReactPointerEvent,
  handlers: {
    start?: () => void;
    move: (dx: number, ev: PointerEvent) => void;
    end: (moved: boolean) => void;
  },
): void {
  if (e.button !== 0) return;
  const x0 = e.clientX;
  let moved = false;
  const onMove = (ev: PointerEvent) => {
    const dx = ev.clientX - x0;
    if (!moved) {
      if (Math.abs(dx) < DRAG_SLOP_PX) return;
      moved = true;
      handlers.start?.();
    }
    handlers.move(dx, ev);
  };
  const onUp = () => {
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    handlers.end(moved);
  };
  window.addEventListener('pointermove', onMove);
  window.addEventListener('pointerup', onUp);
  window.addEventListener('pointercancel', onUp);
}

/** Re-renders ten times a second at most while the rest of the timeline stays put. */
const Timecode = memo(function Timecode({ playhead, total }: { playhead: PlayheadStore; total: number }) {
  const t = usePlayheadTime(playhead);
  return (
    <span className="qe-timecode" role="timer" aria-label="Playhead time">
      {formatClock(t)}
      <span className="qe-timecode__total"> / {formatClock(total)}</span>
    </span>
  );
});

/** Stills of the whole source, once, for every clip to show its own part of. */
function useStrip(sourceUrl: string | null): string | null {
  const [strip, setStrip] = useState<string | null>(null);
  useEffect(() => {
    setStrip(null);
    if (!sourceUrl) return;
    const canvas = document.createElement('canvas');
    canvas.style.cssText = 'position:fixed;left:-3000px;top:0;width:1600px;height:54px;pointer-events:none';
    canvas.setAttribute('aria-hidden', 'true');
    document.body.append(canvas);
    let made: string | null = null;
    let gone = false;
    const watch = new MutationObserver(() => {
      if (!/ready|incomplete/.test(canvas.dataset.frames ?? '')) return;
      watch.disconnect();
      canvas.toBlob((blob) => {
        if (!blob || gone) return;
        made = URL.createObjectURL(blob);
        setStrip(made);
      }, 'image/webp', 0.8);
    });
    watch.observe(canvas, { attributes: true, attributeFilter: ['data-frames'] });
    const stop = mountFilmstrip(canvas, sourceUrl);
    return () => {
      gone = true;
      watch.disconnect();
      stop();
      canvas.remove();
      if (made) URL.revokeObjectURL(made);
    };
  }, [sourceUrl]);
  return strip;
}

/** Where a clip's own part of the strip sits behind it. */
function stripStyle(strip: string | null, from: number, to: number, whole: number): CSSProperties | undefined {
  if (!strip || whole <= 0 || to <= from) return undefined;
  const share = Math.min(1, (to - from) / whole);
  return {
    backgroundImage: `url(${strip})`,
    backgroundSize: `${100 / share}% 100%`,
    backgroundPosition: `${share >= 0.9999 ? 0 : (from / whole / (1 - share)) * 100}% 0`,
  };
}

function EditorTimeline({
  playhead,
  state,
  waveformBars,
  silences,
  beats,
  isPlaying,
  canAddHook,
  silenceDb,
  silencePadMs,
  onSilenceDb,
  onSilencePadMs,
  onTogglePlay,
  onSeek,
  onSplit,
  onDelete,
  onCutSilences,
  onAddHook,
  onRemoveHook,
  commit,
  replace,
  beginChange,
  studio,
}: Props) {
  const strip = useStrip(studio?.sourceUrl ?? null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const needleRef = useRef<HTMLDivElement | null>(null);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const suppressClick = useRef(false);
  const zoomAnchor = useRef<{ t: number; offset: number } | null>(null);
  const hatchId = `qe-hatch-${useId().replace(/:/g, '')}`;

  const [viewWidth, setViewWidth] = useState(720);
  const [zoom, setZoom] = useState(1);
  const [snapOn, setSnapOn] = useState(true);
  // The scale holds still while something is dragged, so the edge stays under the pointer.
  const [frozenPps, setFrozenPps] = useState<number | null>(null);
  const [snapAt, setSnapAt] = useState<number | null>(null);
  const [insertAt, setInsertAt] = useState<number | null>(null);
  const [draggingId, setDraggingId] = useState<string | null>(null);

  const { segments, effects, sourceDuration } = state;
  const totalDur = Math.max(0.1, totalOutputDuration(state));
  const pps = frozenPps ?? (viewWidth * zoom) / totalDur;
  const contentWidth = Math.max(viewWidth, Math.ceil(totalDur * pps));

  const stateRef = useRef(state);
  stateRef.current = state;
  const ppsRef = useRef(pps);
  ppsRef.current = pps;
  const totalRef = useRef(totalDur);
  totalRef.current = totalDur;
  const playingRef = useRef(isPlaying);
  playingRef.current = isPlaying;

  const selectedSeg = segments.find((s) => s.id === state.selectedSegmentId) ?? segments[0] ?? null;
  const hookPieces = segments.filter(isHookSegment).length;
  const hasHook = hookPieces > 0;

  const spans = useMemo(() => segmentOutputSpans({ segments, effects }), [segments, effects]);
  // A freeze placed inside another plays when that one ends, so its marker sits there.
  const freezeSpans = useMemo(
    () => new Map(getSortedFreezeEffects(effects, segments).map((f) => [f.effect.id, f])),
    [effects, segments],
  );
  const beatTimes = useMemo(
    () => beats.flatMap((b) => sourceTimeToOutputTimes({ segments, effects }, b)),
    [beats, segments, effects],
  );
  const silencePieces = useMemo(
    () => silences.flatMap((r) => sourceRangeToOutputRanges({ segments, effects }, r.start, r.end)),
    [silences, segments, effects],
  );

  const inStudio = Boolean(studio);
  const gaps = useMemo(() => (inStudio ? gapBoxes(silencePieces, pps) : []), [inStudio, silencePieces, pps]);

  // The waveform is drawn in output time, so cuts, speed and the hook show as they will play.
  const bars = useMemo(() => {
    if (!waveformBars.length) return [];
    const count = clamp(Math.round(contentWidth / 4), 24, 1600);
    const step = contentWidth / count;
    const timeline = { segments, effects };
    return Array.from({ length: count }, (_, i) => {
      const t = ((i + 0.5) / count) * totalDur;
      const mapping = outputTimeToSourceTime(timeline, t);
      const index = Math.floor(
        clamp(mapping.sourceTime / Math.max(0.1, sourceDuration), 0, 0.9999) * waveformBars.length,
      );
      const level = mapping.isFrozen || mapping.segment?.muted ? 0 : (waveformBars[index] ?? 0.15);
      const h = Math.max(2, level * AUDIO_H * 0.8);
      return { x: i * step, w: Math.max(1, step - 1.5), y: (AUDIO_H - h) / 2, h };
    });
  }, [contentWidth, segments, effects, totalDur, sourceDuration, waveformBars]);

  const tickStep = TICK_STEPS.find((s) => s * pps >= TICK_MIN_PX) ?? 120;
  const ticks = useMemo(() => {
    const list: number[] = [];
    for (let i = 0; i * tickStep <= totalDur + 1e-6; i += 1) list.push(i * tickStep);
    return list;
  }, [tickStep, totalDur]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      setViewWidth(Math.max(160, Math.round(entry.contentRect.width)));
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  // Ctrl or Cmd + wheel zooms about the pointer. React's wheel handler is passive.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      if (!e.ctrlKey && !e.metaKey) return;
      e.preventDefault();
      const offset = e.clientX - el.getBoundingClientRect().left;
      zoomAnchor.current = { t: (el.scrollLeft + offset) / ppsRef.current, offset };
      setZoom((z) => clamp(z * (e.deltaY < 0 ? 1.25 : 0.8), 1, ZOOM_MAX));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, []);

  useLayoutEffect(() => {
    const anchor = zoomAnchor.current;
    const el = scrollRef.current;
    if (!anchor || !el) return;
    zoomAnchor.current = null;
    el.scrollLeft = Math.max(0, anchor.t * pps - anchor.offset);
  }, [pps]);

  // The needle and the slider value follow the playhead in place: no render per frame.
  useLayoutEffect(() => {
    const place = (t: number) => {
      const x = clamp(t, 0, totalRef.current) * ppsRef.current;
      if (needleRef.current) needleRef.current.style.transform = `translateX(${x}px)`;
      const ruler = rulerRef.current;
      if (ruler) {
        ruler.setAttribute('aria-valuenow', t.toFixed(2));
        ruler.setAttribute('aria-valuetext', `${formatClock(t)} of ${formatClock(totalRef.current)}`);
      }
      const scroller = scrollRef.current;
      if (scroller && playingRef.current) {
        const left = scroller.scrollLeft;
        const width = scroller.clientWidth;
        if (x > left + width - 32 || x < left) scroller.scrollLeft = Math.max(0, x - width * 0.3);
      }
    };
    place(playhead.get());
    return playhead.subscribe(place);
  }, [playhead, pps, totalDur]);

  const setZoomAtPlayhead = (next: number) => {
    const el = scrollRef.current;
    if (el) {
      const t = playhead.get();
      const offset = clamp(t * pps - el.scrollLeft, 0, el.clientWidth);
      zoomAnchor.current = { t, offset };
    }
    setZoom(clamp(next, 1, ZOOM_MAX));
  };

  const timeAtClientX = (clientX: number): number => {
    const rect = contentRef.current?.getBoundingClientRect();
    if (!rect) return 0;
    return clamp((clientX - rect.left) / ppsRef.current, 0, totalRef.current);
  };

  const snapTargets = (s: QuickEditorState): number[] => {
    const cuts = segmentOutputSpans(s).flatMap((span) => [span.start, span.end]);
    return [playhead.get(), ...cuts, ...beatTimes];
  };

  /** True once, right after a drag, so the click that follows it does nothing. */
  const swallowClick = (): boolean => {
    if (!suppressClick.current) return false;
    suppressClick.current = false;
    return true;
  };

  const endDrag = (moved: boolean) => {
    setFrozenPps(null);
    setSnapAt(null);
    setInsertAt(null);
    setDraggingId(null);
    if (!moved) return;
    suppressClick.current = true;
    // A drag that ends off its button, or on a trim edge, gets no click of its own;
    // the click a mouse drag does get fires in this same task, before this runs.
    window.setTimeout(() => {
      suppressClick.current = false;
    }, 0);
  };

  // ---------- Clips on the video lane: drag to reorder, edges to trim ----------

  const onClipPointerDown = (e: ReactPointerEvent, segId: string) => {
    const s0 = stateRef.current;
    const from = s0.segments.findIndex((s) => s.id === segId);
    if (from < 0 || isHookSegment(s0.segments[from])) return;
    const spans0 = segmentOutputSpans(s0);
    const others = s0.segments
      .map((seg, i) => ({ seg, span: spans0[i] }))
      .filter((o) => o.seg.id !== segId);
    const firstMovable = isHookSegment(s0.segments[0]) ? 1 : 0;
    let toIndex = from;
    startDrag(e, {
      start: () => setDraggingId(segId),
      move: (_dx, ev) => {
        const t = timeAtClientX(ev.clientX);
        const before = others.filter((o) => (o.span.start + o.span.end) / 2 < t).length;
        toIndex = Math.max(firstMovable, before);
        setInsertAt(toIndex < others.length ? others[toIndex].span.start : (others[others.length - 1]?.span.end ?? 0));
      },
      end: (moved) => {
        endDrag(moved);
        if (!moved) return;
        if (moveSegment(stateRef.current.segments, segId, toIndex) === stateRef.current.segments) return;
        commit((prev) => retimeSegments(prev, moveSegment(prev.segments, segId, toIndex)).state);
      },
    });
  };

  const onEdgePointerDown = (e: ReactPointerEvent, segId: string, edge: 'start' | 'end') => {
    e.stopPropagation();
    const s0 = stateRef.current;
    const i = s0.segments.findIndex((s) => s.id === segId);
    if (i < 0) return;
    const pps0 = ppsRef.current;
    const end0 = segmentOutputSpans(s0)[i].end;
    // A start edge ripples (the clip keeps its place), so only the end edge snaps.
    const targets = edge === 'end' ? snapTargets(s0).filter((t) => Math.abs(t - end0) > 1e-6) : [];
    const snapping = snapOn;
    // Each step is worked out from the edit as the drag found it, so an edge dragged in and back out
    // brings back what sat on that footage.
    const bases = new WeakMap<QuickEditorState, QuickEditorState>();
    startDrag(e, {
      start: () => {
        beginChange();
        setFrozenPps(pps0);
        setDraggingId(segId);
      },
      move: (dx) => {
        let delta = dx / pps0;
        if (edge === 'end' && snapping) {
          const snapped = snapTime(end0 + delta, targets, SNAP_PX / pps0);
          delta = snapped.time - end0;
          setSnapAt(snapped.target);
        }
        replace((prev) => {
          const base = bases.get(prev) ?? prev;
          const next = retimeSegments(base, trimSegmentEdge(s0.segments, segId, edge, delta, base.sourceDuration)).state;
          bases.set(next, base);
          return next;
        });
      },
      end: endDrag,
    });
  };

  const onClipKeyDown = (e: ReactKeyboardEvent, segId: string, index: number) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const dir = e.key === 'ArrowLeft' ? -1 : 1;
    if (e.shiftKey) {
      commit((prev) =>
        retimeSegments(prev, trimSegmentEdge(prev.segments, segId, 'end', dir * 0.1, prev.sourceDuration)).state);
    } else {
      commit((prev) => retimeSegments(prev, moveSegment(prev.segments, segId, index + dir)).state);
    }
  };

  // ---------- Captions, effects, stickers and sounds: drag to move ----------

  /** Where an item shows: a freeze where playback puts it, anything else at its own start. */
  const shownStart = (s: QuickEditorState, ref: TimelineItemRef): number | null =>
    (ref.kind === 'effect'
      ? getSortedFreezeEffects(s.effects, s.segments).find((f) => f.effect.id === ref.id)?.outputStart
      : undefined) ?? timelineItemStart(s, ref);

  // A drag or nudge moves an item from where it shows, so a freeze lands where it is dropped.
  const onItemPointerDown = (e: ReactPointerEvent, ref: TimelineItemRef) => {
    const s0 = stateRef.current;
    const start0 = shownStart(s0, ref);
    if (start0 === null) return;
    const pps0 = ppsRef.current;
    const targets = snapTargets(s0);
    const snapping = snapOn;
    // As for an edge: each step starts from the edit as the drag found it.
    const bases = new WeakMap<QuickEditorState, QuickEditorState>();
    startDrag(e, {
      start: () => {
        beginChange();
        setFrozenPps(pps0);
        setDraggingId(ref.id);
      },
      move: (dx) => {
        let next = Math.max(0, start0 + dx / pps0);
        if (snapping) {
          const snapped = snapTime(next, targets, SNAP_PX / pps0);
          next = snapped.time;
          setSnapAt(snapped.target);
        }
        replace((prev) => {
          const base = bases.get(prev) ?? prev;
          const cur = timelineItemStart(base, ref);
          if (cur === null) return prev;
          const moved = followFreezes(base, shiftTimelineItem(base, ref, next - cur));
          bases.set(moved, base);
          return moved;
        });
      },
      end: endDrag,
    });
  };

  const onItemKeyDown = (e: ReactKeyboardEvent, ref: TimelineItemRef) => {
    if (!e.altKey || (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight')) return;
    e.preventDefault();
    const step = (e.shiftKey ? 1 : 0.1) * (e.key === 'ArrowLeft' ? -1 : 1);
    commit((prev) => {
      const shown = shownStart(prev, ref);
      const cur = timelineItemStart(prev, ref);
      return shown === null || cur === null ? prev : followFreezes(prev, shiftTimelineItem(prev, ref, shown + step - cur));
    });
  };

  const renderItem = (ref: TimelineItemRef, start: number, end: number, label: string) => (
    <button
      key={ref.id}
      type="button"
      className="qe-item"
      data-kind={ref.kind}
      data-id={ref.id}
      data-dragging={draggingId === ref.id ? 'true' : undefined}
      aria-pressed={studio ? studio.picked?.id === ref.id : undefined}
      style={{ left: start * pps, width: Math.max(MIN_ITEM_PX, (end - start) * pps) }}
      aria-label={`${label}, at ${formatClock(start)}`}
      title="Drag to move. Alt and an arrow key nudge it."
      onPointerDown={(e) => onItemPointerDown(e, ref)}
      onClick={() => {
        if (swallowClick()) return;
        onSeek(start);
        studio?.onPick(ref);
      }}
      onKeyDown={(e) => onItemKeyDown(e, ref)}
    >
      <span className="qe-item__label">{label}</span>
    </button>
  );

  // ---------- Scrubbing ----------

  const scrubTo = (clientX: number) => onSeek(timeAtClientX(clientX));

  const onRulerKeyDown = (e: ReactKeyboardEvent) => {
    const t = playhead.get();
    const jumps: Record<string, number> = { ArrowLeft: -0.1, ArrowRight: 0.1, PageDown: -1, PageUp: 1 };
    if (e.key in jumps) {
      e.preventDefault();
      onSeek(clamp(t + jumps[e.key] * (e.shiftKey ? 10 : 1), 0, totalDur));
    } else if (e.key === 'Home' || e.key === 'End') {
      e.preventDefault();
      onSeek(e.key === 'Home' ? 0 : totalDur);
    }
  };

  const frameStep = 1 / state.fps;
  const silenceCount = silences.length;
  return (
    <section className="qe-timeline" aria-label="Timeline">
      {studio ? <StudioBar
        studio={studio} playhead={playhead} total={totalDur} source={sourceDuration} isPlaying={isPlaying}
        canSplit={segments.length > 0} canRemove={segments.length > 1 || Boolean(studio.picked && studio.picked.kind !== 'clip')}
        onTogglePlay={onTogglePlay} onSplit={onSplit} onRemove={onDelete}
        onStep={(by) => onSeek(clamp(playhead.get() + by * frameStep, 0, totalDur))}
        snapOn={snapOn} onSnap={() => setSnapOn((on) => !on)} zoom={zoom} onZoom={setZoomAtPlayhead}
      /> : <div className="qe-transport">
        <div className="qe-transport__group">
          <button
            type="button"
            className="qe-btn qe-btn--play"
            onClick={onTogglePlay}
            aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
          >
            <WorkspaceIcon name={isPlaying ? 'pause' : 'play'} size={16} />
            {isPlaying ? 'Pause' : 'Play'}
          </button>
          <button
            type="button"
            className="qe-btn qe-btn--quiet qe-btn--icon"
            onClick={() => onSeek(Math.max(0, playhead.get() - frameStep))}
            aria-label="Previous frame"
          >
            −1f
          </button>
          <button
            type="button"
            className="qe-btn qe-btn--quiet qe-btn--icon"
            onClick={() => onSeek(Math.min(totalDur, playhead.get() + frameStep))}
            aria-label="Next frame"
          >
            +1f
          </button>
          <Timecode playhead={playhead} total={totalDur} />
        </div>

        <div className="qe-transport__group qe-transport__tools">
          <button type="button" className="qe-btn" onClick={onSplit} title="Split at the playhead (B)">
            Split
          </button>
          <button type="button" className="qe-btn" disabled={segments.length <= 1 || !selectedSeg} onClick={onDelete}
            title={segments.length <= 1 ? 'Split the clip first' : !selectedSeg ? 'Pick a segment first' : undefined}>
            Delete segment
          </button>
          <button type="button" className="qe-btn" disabled={silenceCount === 0} onClick={onCutSilences}>
            {silenceCount > 0 ? `Cut ${plural(silenceCount, 'silence', 'silences')}` : 'No silences to cut'}
          </button>
          {hasHook ? (
            <button type="button" className="qe-btn" onClick={onRemoveHook}>
              Remove hook
            </button>
          ) : (
            <button
              type="button"
              className="qe-btn"
              disabled={!canAddHook}
              onClick={onAddHook}
              title="Copies the loudest second to the start"
            >
              Hook: loudest second first
            </button>
          )}
        </div>

        <div className="qe-transport__group qe-transport__view">
          <button
            type="button"
            className="qe-btn qe-btn--quiet"
            aria-pressed={snapOn}
            onClick={() => setSnapOn((on) => !on)}
            title="Pull drags onto the playhead, cuts and sound hits"
          >
            Snap
          </button>
          <button
            type="button"
            className="qe-btn qe-btn--quiet qe-btn--icon"
            aria-label="Zoom out"
            disabled={zoom <= 1}
            title={zoom <= 1 ? 'The whole clip is in view' : undefined}
            onClick={() => setZoomAtPlayhead(zoom / 1.5)}
          >
            −
          </button>
          <input
            type="range"
            className="qe-zoom"
            aria-label="Timeline zoom"
            aria-valuetext={`${Math.round(zoom * 100)}%`}
            style={{ '--qe-fill': `${((zoom - 1) / (ZOOM_MAX - 1)) * 100}%` } as CSSProperties}
            min={1}
            max={ZOOM_MAX}
            step={0.25}
            value={zoom}
            onChange={(e) => setZoomAtPlayhead(Number(e.target.value))}
          />
          <button
            type="button"
            className="qe-btn qe-btn--quiet qe-btn--icon"
            aria-label="Zoom in"
            disabled={zoom >= ZOOM_MAX}
            title={zoom >= ZOOM_MAX ? 'This is as close as it goes' : undefined}
            onClick={() => setZoomAtPlayhead(zoom * 1.5)}
          >
            +
          </button>
        </div>
      </div>}

      <div className="qe-lanes">
        {studio ? (
          <div className="qe-lanes__heads" role="group" aria-label="Timeline rows">
            <span className="qe-lanes__head qe-lanes__head--ruler" />
            {ROWS.filter(([row]) => row !== 'overlays' || state.stickers.length > 0).map(([row, name, opens]) => (
              <button key={row} type="button" className="qe-lanes__head" data-lane={row} aria-label={`${name} row: ${opens}`} title={`${opens[0].toUpperCase()}${opens.slice(1)}`} onClick={() => studio.onRow(row)}>{name}</button>
            ))}
          </div>
        ) : <div className="qe-lanes__heads" aria-hidden="true">
          <span className="qe-lanes__head qe-lanes__head--ruler" />
          <span className="qe-lanes__head" data-lane="video">Video</span>
          <span className="qe-lanes__head" data-lane="captions">Captions</span>
          <span className="qe-lanes__head" data-lane="effects">Effects</span>
          <span className="qe-lanes__head" data-lane="overlays">Overlays</span>
          <span className="qe-lanes__head" data-lane="audio">Audio</span>
        </div>}

        <div className="qe-lanes__scroll" ref={scrollRef}>
          <div className="qe-lanes__content" ref={contentRef} style={{ width: contentWidth }}>
            <div
              ref={rulerRef}
              className="qe-ruler"
              role="slider"
              tabIndex={0}
              aria-label="Timeline playhead scrub bar"
              aria-valuemin={0}
              aria-valuemax={Number(totalDur.toFixed(2))}
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture?.(e.pointerId);
                scrubTo(e.clientX);
              }}
              onPointerMove={(e) => {
                if (e.buttons === 1) scrubTo(e.clientX);
              }}
              onKeyDown={onRulerKeyDown}
            >
              {/* The Studio leaves out a label the end of the ruler would cut in half. */}
              {ticks.filter((t) => !studio || t === 0 || t * pps + 36 <= contentWidth).map((t) => (
                <span key={t} className="qe-ruler__tick" style={{ left: t * pps }}>
                  {formatTick(t, tickStep)}
                </span>
              ))}
            </div>

            <div className="qe-lane" data-lane="video" role="group" aria-label="Edited segments">
              {segments.map((seg, idx) => {
                const span = spans[idx];
                const hook = isHookSegment(seg);
                const outDur = span.end - span.start;
                // The Studio marks what Remove would take: a clip only while nothing else is picked.
                const on = studio?.picked ? studio.picked.id === seg.id : seg.id === selectedSeg?.id && (!studio || segments.length > 1);
                const transition = seg.transitionIn && idx > 0 ? TRANSITIONS.find((x) => x.id === seg.transitionIn) : null;
                // The label sits on footage that stays, never half behind a quiet gap.
                const spot = studio && gaps.length ? labelSpot(span.start, span.end, silencePieces, pps, 84) : 0;
                return (
                  <div
                    key={seg.id}
                    className="qe-clip"
                    data-id={seg.id}
                    data-hook={hook ? 'true' : undefined}
                    data-selected={on ? 'true' : undefined}
                    data-dragging={draggingId === seg.id ? 'true' : undefined}
                    style={{
                      left: span.start * pps,
                      width: Math.max(4, outDur * pps),
                      ...stripStyle(strip, seg.sourceStart, seg.sourceEnd, sourceDuration),
                    }}
                  >
                    <button
                      type="button"
                      className="qe-segment-chip"
                      aria-pressed={studio ? studio.picked?.id === seg.id : on}
                      data-tucked={spot === null ? 'true' : undefined}
                      style={spot ? { paddingLeft: spot + 8 } : undefined}
                      title={hook ? 'The hook stays first' : 'Drag to reorder. Alt and an arrow key move it.'}
                      onPointerDown={(e) => onClipPointerDown(e, seg.id)}
                      onClick={() => {
                        if (swallowClick()) return;
                        replace((prev) => ({ ...prev, selectedSegmentId: seg.id }));
                        studio?.onPick({ kind: 'clip', id: seg.id });
                      }}
                      onKeyDown={(e) => onClipKeyDown(e, seg.id, idx)}
                    >
                      <span className="qe-segment-chip__name">
                        {hook ? 'Hook' : studio ? (segments.length - hookPieces > 1 ? `Part ${idx + 1 - hookPieces}` : 'Whole clip') : `#${idx + 1 - hookPieces}`}
                      </span>
                      <span className="qe-segment-chip__meta">
                        {outDur.toFixed(1)}s · {seg.ramp ? SPEED_RAMP_PRESETS[seg.ramp].label : speedLabel(seg.speed)}
                        {seg.muted ? ' · muted' : ''}
                      </span>
                      {seg.ramp ? (
                        <svg className="qe-segment-chip__ramp" viewBox="0 0 40 12" aria-hidden="true">
                          <path d={rampCurvePath(seg.ramp, 40, 12)} />
                        </svg>
                      ) : null}
                    </button>
                    {transition ? (
                      <span className="qe-clip__transition" title={`${transition.label} in`} aria-hidden="true" />
                    ) : null}
                    {hook ? null : (
                      <>
                        <span
                          className="qe-clip__edge"
                          data-edge="start"
                          aria-hidden="true"
                          onPointerDown={(e) => onEdgePointerDown(e, seg.id, 'start')}
                        />
                        <span
                          className="qe-clip__edge"
                          data-edge="end"
                          aria-hidden="true"
                          onPointerDown={(e) => onEdgePointerDown(e, seg.id, 'end')}
                        />
                      </>
                    )}
                  </div>
                );
              })}
              {gaps.map(({ piece, left, before, wide, after }) => (
                <button
                  key={`gap-${piece.start}`}
                  type="button"
                  className="su-gap"
                  style={{ left, width: before + wide + after, padding: `0 ${after}px 0 ${before}px` }}
                  aria-label={`Cut the quiet gap at ${formatClock(piece.start)}, ${(piece.end - piece.start).toFixed(1)} seconds`}
                  title="Cut this quiet gap"
                  onClick={() => studio?.onCutGap(piece)}
                >
                  <span>{wide > 34 ? `${(piece.end - piece.start).toFixed(1)} s${wide > 78 ? ' quiet' : ''}` : ''}</span>
                </button>
              ))}
              {studio?.marks.map((m) => <span key={`${m.start} ${m.end}`} className="su-would" style={{ left: m.start * pps, width: (m.end - m.start) * pps }} aria-hidden="true" />)}
              {insertAt !== null ? (
                <span className="qe-insert" style={{ transform: `translateX(${insertAt * pps}px)` }} aria-hidden="true" />
              ) : null}
            </div>

            <div className="qe-lane" data-lane="captions" role="group" aria-label="Caption lines">
              {state.captions.lines.map((line) =>
                renderItem({ kind: 'caption', id: line.id }, line.start, line.end, line.text || 'Caption'),
              )}
              {studio && state.captions.lines.length === 0 ? <TypeCaption onType={studio.onType} /> : null}
            </div>

            <div className="qe-lane" data-lane="effects" role="group" aria-label="Effects">
              {effects.map((eff) => {
                const freeze = freezeSpans.get(eff.id);
                return renderItem(
                  { kind: 'effect', id: eff.id },
                  freeze?.outputStart ?? eff.start,
                  freeze?.outputEnd ?? eff.start + eff.duration,
                  effectName(eff),
                );
              })}
              {studio && effects.length === 0 ? <button type="button" className="su-empty" onPointerDown={(e) => e.stopPropagation()} onClick={() => studio.onRow('effects')}>Add an effect at the playhead</button> : null}
            </div>

            {studio && state.stickers.length === 0 ? null : (
              <div className="qe-lane" data-lane="overlays" role="group" aria-label="Stickers">
                {state.stickers.map((stk) => renderItem({ kind: 'sticker', id: stk.id }, stk.start, stk.end, stk.name))}
              </div>
            )}

            <div className="qe-lane" data-lane="audio" role="group" aria-label="Sound">
              <svg
                className="qe-wave"
                width={contentWidth}
                height={AUDIO_H}
                viewBox={`0 0 ${contentWidth} ${AUDIO_H}`}
                aria-hidden="true"
              >
                <defs>
                  <pattern id={hatchId} width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <rect className="qe-wave__hatch-wash" width="9" height="9" />
                    <rect className="qe-wave__hatch-line" width="2" height="9" />
                  </pattern>
                </defs>
                {silencePieces.map((piece, i) => (
                  <rect
                    key={`s${i}`}
                    className="qe-wave__silence"
                    x={piece.start * pps}
                    y={0}
                    width={Math.max(1, (piece.end - piece.start) * pps)}
                    height={AUDIO_H}
                    fill={`url(#${hatchId})`}
                  />
                ))}
                {bars.map((bar, i) => (
                  <rect key={i} className="qe-wave__bar" x={bar.x} y={bar.y} width={bar.w} height={bar.h} />
                ))}
                {beatTimes.map((t, i) => (
                  <rect
                    key={`b${i}`}
                    className="qe-wave__beat"
                    x={t * pps - 3}
                    y={2}
                    width={6}
                    height={6}
                    transform={`rotate(45 ${t * pps} 5)`}
                  />
                ))}
              </svg>
              {studio && !bars.length && !state.audio.sfxCues.length ? <em className="su-empty">{studio.noSound}</em> : null}
              {state.audio.sfxCues.map((cue) =>
                renderItem({ kind: 'sfx', id: cue.id }, cue.time, cue.time + 0.25, SFX_LABELS[cue.kind]),
              )}
            </div>

            {snapAt !== null ? (
              <span className="qe-snap" style={{ transform: `translateX(${snapAt * pps}px)` }} aria-hidden="true" />
            ) : null}
            <div ref={needleRef} className="qe-needle" aria-hidden="true" />
          </div>
        </div>
      </div>

      {studio ? null : (
        <Fragment>
          <p className="qe-track-legend">
            {hasHook ? <span>Outlined: the hook, played first.</span> : null}
            {silencePieces.length > 0 ? <span>Hatched: silence the cut would remove.</span> : null}
            {beatTimes.length > 0 ? <span>Diamonds: sharp hits in the sound.</span> : null}
          </p>
          <div className="qe-clip-tools">
            <ClipTools state={state} commit={commit} />
            <div className="qe-clip-tools__group" role="group" aria-label="Silence finder">
              <Fader
                label="Silence below"
                value={silenceDb}
                min={-60}
                max={-20}
                step={1}
                unit=" dB"
                onChange={onSilenceDb}
              />
              <Fader
                label="Keep around speech"
                value={silencePadMs}
                min={0}
                max={300}
                step={10}
                unit=" ms"
                onChange={onSilencePadMs}
              />
            </div>
          </div>
        </Fragment>
      )}
    </section>
  );
}

/** Speed, ramp, transition and sound of the clip that is picked, or of the one the Studio names. */
export function ClipTools({ state, commit, id, silent }: { state: QuickEditorState; commit: Props['commit']; id?: string; /** The video has no sound to mute. */ silent?: boolean }) {
  const { segments } = state;
  const selectedSeg = segments.find((s) => s.id === (id ?? state.selectedSegmentId)) ?? segments[0] ?? null;
  if (!selectedSeg) return null;
  const selectedFirst = segments.indexOf(selectedSeg) <= 0;
  return (
    <div className="qe-clip-tools__group" role="group" aria-label="Selected clip">
      <label className="qe-field">
        <span className="qe-field__label">Speed</span>
        <select
          className="qe-select"
          aria-label={id ? undefined : 'Selected segment speed'}
          disabled={Boolean(selectedSeg.ramp)}
          value={String(selectedSeg.speed)}
          onChange={(e) =>
            commit((prev) => retimeSegments(
              prev, setSegmentSpeed(prev.segments, selectedSeg.id, Number.parseFloat(e.target.value) || 1),
            ).state)
          }
        >
          {SPEEDS.includes(selectedSeg.speed) ? null : (
            // A piece cut from a ramped segment keeps its own average speed.
            <option value={String(selectedSeg.speed)}>{speedLabel(selectedSeg.speed)}</option>
          )}
          {SPEEDS.map((speed) => (
            <option key={speed} value={String(speed)}>
              {speed}x
            </option>
          ))}
        </select>
      </label>
      <label className="qe-field">
        <span className="qe-field__label">{id ? 'Change speed as it plays' : 'Speed ramp'}</span>
        <span className="qe-field__row">
          <select
            className="qe-select"
            value={selectedSeg.ramp ?? ''}
            onChange={(e) =>
              commit((prev) => retimeSegments(prev, updateSegment(prev.segments, selectedSeg.id, {
                ramp: (e.target.value || null) as SpeedRampId | null,
              })).state)
            }
          >
            <option value="">None</option>
            {(Object.keys(SPEED_RAMP_PRESETS) as SpeedRampId[]).map((id) => (
              <option key={id} value={id}>
                {SPEED_RAMP_PRESETS[id].label}
              </option>
            ))}
          </select>
          {selectedSeg.ramp ? (
            <svg className="qe-ramp-preview" viewBox="0 0 64 22" aria-hidden="true">
              <path d={rampCurvePath(selectedSeg.ramp, 64, 22)} />
            </svg>
          ) : null}
        </span>
      </label>
      {id && selectedFirst ? null : <label className="qe-field">
        <span className="qe-field__label">Transition in</span>
        <select
          className="qe-select"
          disabled={selectedFirst}
          title={selectedFirst ? 'The first clip has nothing to come in from' : undefined}
          value={selectedFirst ? '' : (selectedSeg.transitionIn ?? '')}
          onChange={(e) =>
            commit((prev) => ({
              ...prev,
              segments: updateSegment(prev.segments, selectedSeg.id, {
                transitionIn: (e.target.value || null) as TransitionKind | null,
              }),
            }))
          }
        >
          <option value="">{id ? 'None' : 'Cut'}</option>
          {TRANSITIONS.map((x) => (
            <option key={x.id} value={x.id}>
              {x.label}
            </option>
          ))}
        </select>
      </label>}
      {silent ? null : <button
        type="button"
        className="qe-btn qe-btn--quiet"
        aria-pressed={selectedSeg.muted}
        onClick={() =>
          commit((prev) => ({
            ...prev,
            segments: setSegmentMuted(prev.segments, selectedSeg.id, !selectedSeg.muted),
          }))
        }
      >
        {selectedSeg.muted ? 'Unmute' : 'Mute'} {id ? 'this part' : 'segment'}
      </button>}
    </div>
  );
}

/** The empty captions row takes a caption straight away. */
function TypeCaption({ onType }: { onType: (text: string) => void }) {
  const [text, setText] = useState('');
  return (
    <form className="su-type" onSubmit={(e) => { e.preventDefault(); if (text.trim()) onType(text.trim()); }}>
      <input type="text" aria-label="Type a caption for this moment" placeholder="Type a caption for this moment" maxLength={300} value={text} onChange={(e) => setText(e.target.value)} />
      {text.trim() ? <button type="submit">Add</button> : null}
    </form>
  );
}

type BarProps = {
  studio: StudioTimeline;
  playhead: PlayheadStore;
  total: number;
  source: number;
  isPlaying: boolean;
  canSplit: boolean;
  canRemove: boolean;
  onTogglePlay: () => void;
  onStep: (frames: number) => void;
  onSplit: () => void;
  onRemove: () => void;
  snapOn: boolean;
  onSnap: () => void;
  zoom: number;
  onZoom: (zoom: number) => void;
};

/** The Studio's one row above the lanes: undo, cut, play, how long it is now, zoom. */
function StudioBar({
  studio, playhead, total, source, isPlaying, canSplit, canRemove, onTogglePlay, onStep, onSplit, onRemove,
  snapOn, onSnap, zoom, onZoom,
}: BarProps) {
  const cut = source - total;
  return (
    <div className="su-tlbar">
      <button type="button" className="su-ib" aria-label="Undo" title="Undo (Ctrl Z)" disabled={!studio.canUndo} onClick={studio.onUndo}><SuIcon name="undo" /></button>
      <button type="button" className="su-ib" aria-label="Redo" title="Redo (Ctrl Y)" disabled={!studio.canRedo} onClick={studio.onRedo}><SuIcon name="redo" /></button>
      <i className="su-sep" />
      <button type="button" className="su-tb" aria-label="Split" title="Split at the playhead (S)" disabled={!canSplit} onClick={onSplit}><SuIcon name="split" /><span>Split</span></button>
      <button type="button" className="su-tb" aria-label="Remove" title={canRemove ? 'Remove what is picked (Delete)' : 'Split the clip or pick an effect first'} disabled={!canRemove} onClick={onRemove}><SuIcon name="trash" /><span>Remove</span></button>
      <div className="su-mid">
        <button type="button" className="su-ib su-step" aria-label="Previous frame" title="Previous frame (,)" onClick={() => onStep(-1)}><SuIcon name="back" /></button>
        <button type="button" className="su-ib su-play" aria-label={isPlaying ? 'Pause' : 'Play'} title="Play or pause (Space)" onClick={onTogglePlay}><SuIcon name={isPlaying ? 'pause' : 'play'} size={20} /></button>
        <button type="button" className="su-ib su-step" aria-label="Next frame" title="Next frame (.)" onClick={() => onStep(1)}><SuIcon name="next" /></button>
        <Timecode playhead={playhead} total={total} />
      </div>
      <span className="su-outlen">{Math.abs(cut) < 0.05 ? `${formatClock(total)} long` : <><b>{formatClock(total)}</b> from {formatClock(source)}</>}</span>
      <button type="button" className="su-tb su-snap" aria-pressed={snapOn} title="Pull drags onto the playhead, cuts and beats" onClick={onSnap}><SuIcon name="magnet" /><span>Snap</span></button>
      <label className="su-zm"><SuIcon name="zoom" /><input type="range" aria-label="Timeline zoom" aria-valuetext={`${Math.round(zoom * 100)}%`} min={1} max={ZOOM_MAX} step={0.25} value={zoom} onChange={(e) => onZoom(Number(e.target.value))} /></label>
    </div>
  );
}

export default memo(EditorTimeline);
