import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { PAD_LABELS, cutsKey, timeWithGaps, zapGaps, zapShare, zapTimeAt } from './deck';
import type { Gap, Spark, ZapPair } from './deck';
import { outputTimeToSourceTime, sourceRangeToOutputRanges, totalOutputDuration } from './model';
import type { PadKind, QuickEditorState, SilenceRegion } from './model';
import { motionMs, prefersReducedMotion, tween } from './motion';
import type { PlayheadStore } from './playhead';
import { usePlayheadTime } from './playhead';
import { formatClock } from './timecode';
import { DeckIcon } from './ui';
import type { DeckIconName } from './ui';

const PADS: ReadonlyArray<{ pad: PadKind; key: string; icon: DeckIconName; name: string; sub: string }> = [
  { pad: 'zoom', key: '1', icon: 'zoom', name: 'Zoom', sub: 'Punch in + whoosh' },
  { pad: 'freeze', key: '2', icon: 'freeze', name: 'Freeze', sub: '1 s hold + riser' },
  { pad: 'boom', key: '3', icon: 'boom', name: 'Boom', sub: 'Bass + shake + flash' },
  { pad: 'split', key: '4', icon: 'split', name: 'Split', sub: 'Cut on the beat' },
  { pad: 'speed', key: '5', icon: 'speed', name: 'Speed', sub: 'Slow-mo + turbo' },
];

/** Bars across the strip; the SVG stretches them to its width. */
const STRIP_BARS = 150;
const VIEW_W = 700;
const VIEW_H = 76;

/** Gaps shorter than this are not hatched on the strip. */
const MIN_DEAD = 0.05;

/** Zap in motion: p runs from the edit with its gaps (0) to the edit with them cut (1). */
type Morph = {
  gaps: Gap[];
  /** The edit with its gaps, which the strip draws from while they close. */
  from: QuickEditorState;
  total: number;
  cutTotal: number;
  /** Zap or Redo; Undo plays it backwards. */
  forward: boolean;
  p: number;
};

/** The sound level of the frame that plays at output time t; a freeze frame is silent. */
function levelAt(state: QuickEditorState, waveformBars: number[], t: number): number {
  const mapped = outputTimeToSourceTime(state, t);
  if (mapped.isFrozen || waveformBars.length === 0) return 0.04;
  const idx = Math.min(waveformBars.length - 1, Math.floor((mapped.sourceTime / state.sourceDuration) * waveformBars.length));
  return waveformBars[Math.max(0, idx)] ?? 0;
}

type Props = {
  playhead: PlayheadStore;
  state: QuickEditorState;
  /** Source-time sound levels, 0–1, spread evenly over the source. */
  waveformBars: number[];
  silences: SilenceRegion[];
  /** Beats in output time. */
  beats: number[];
  sparks: Spark[];
  isPlaying: boolean;
  /** Simple mode shows the transport and the strip; Pro has the full timeline instead. */
  showStrip: boolean;
  /** The pads, beats and sparks show once effects are opened, and always in Pro. */
  showPads: boolean;
  flash: PadKind | null;
  note: string | null;
  /** The last Zap, so the strip closes its gaps, and opens them again on Undo. */
  zapPair: ZapPair | null;
  /** Simple's pads, open or not: the Play row has a toggle for them, as the
      panel's Finish group does. */
  effectsOpen: boolean;
  onEffects: (open: boolean) => void;
  onTogglePlay: () => void;
  onSeek: (t: number) => void;
  onPad: (pad: PadKind) => void;
  onRemoveSpark: (id: string) => void;
};

function BeatDeck({
  playhead,
  state,
  waveformBars,
  silences,
  beats,
  sparks,
  isPlaying,
  showStrip,
  showPads,
  flash,
  note,
  zapPair,
  effectsOpen,
  onEffects,
  onTogglePlay,
  onSeek,
  onPad,
  onRemoveSpark,
}: Props) {
  const total = Math.max(0.1, totalOutputDuration(state));
  const now = usePlayheadTime(playhead);
  const sliderRef = useRef<HTMLDivElement | null>(null);
  const needleRef = useRef<HTMLSpanElement | null>(null);
  const playedRef = useRef<SVGRectElement | null>(null);

  // Zap closes the hatched gaps over one step of the motion scale and the clock
  // counts down with them; Undo opens them again. The edit itself has already
  // changed: only the drawing moves.
  const [morph, setMorph] = useState<Morph | null>(null);
  const cutsRef = useRef(cutsKey(state));
  useLayoutEffect(() => {
    const before = cutsRef.current;
    const after = cutsKey(state);
    cutsRef.current = after;
    if (before === after || !zapPair || !showStrip || prefersReducedMotion()) return;
    const gapsKey = cutsKey(zapPair.gaps);
    const cutKey = cutsKey(zapPair.cut);
    const forward = before === gapsKey && after === cutKey;
    if (!forward && !(before === cutKey && after === gapsKey)) return;
    const fromTotal = Math.max(0.1, totalOutputDuration(zapPair.gaps));
    const cutTotal = Math.max(0.1, totalOutputDuration(zapPair.cut));
    const gaps = zapGaps(zapPair.gaps, silences, fromTotal);
    const cutAway = gaps.reduce((sum, g) => sum + g.end - g.start, 0);
    // When Zap also dropped slivers too short to keep, the gaps alone don't add
    // up to the cut: the strip just changes, rather than drawing a wrong story.
    if (Math.abs(fromTotal - cutAway - cutTotal) > 0.05) return;
    const frame = (k: number) =>
      setMorph({ gaps, from: zapPair.gaps, total: fromTotal, cutTotal, forward, p: forward ? k : 1 - k });
    frame(0);
    const stop = tween(motionMs('--rf-motion-slow', 220), frame, () => setMorph(null));
    return () => {
      stop();
      setMorph(null);
    };
  }, [state, zapPair, silences, showStrip]);

  /** Where output time t of the edit on show sits along the strip, 0 to 1. */
  const shareOf = useCallback(
    (t: number) => {
      if (!morph) return t / total;
      const u = morph.forward ? timeWithGaps(morph.gaps, t) : t;
      return zapShare(morph.gaps, morph.total, morph.p, u);
    },
    [morph, total],
  );
  const shownTotal = morph ? morph.total + (morph.cutTotal - morph.total) * morph.p : total;

  // The strip reads in output time: each bar takes the level of the source frame
  // it plays, and a freeze frame is silent.
  const bars = useMemo(() => {
    const out: number[] = [];
    for (let i = 0; i < STRIP_BARS; i++) {
      const at = (i + 0.5) / STRIP_BARS;
      out.push(
        morph
          ? levelAt(morph.from, waveformBars, zapTimeAt(morph.gaps, morph.total, morph.p, at))
          : levelAt(state, waveformBars, at * total),
      );
    }
    return out;
  }, [morph, state, waveformBars, total]);

  // Hatched gaps as shares of the strip.
  const dead = useMemo(() => {
    if (morph) {
      return morph.gaps
        .filter((g) => g.end - g.start > MIN_DEAD)
        .map((g) => ({
          start: zapShare(morph.gaps, morph.total, morph.p, g.start),
          end: zapShare(morph.gaps, morph.total, morph.p, g.end),
        }));
    }
    return silences
      .flatMap((r) => sourceRangeToOutputRanges(state, r.start, r.end))
      .filter((r) => r.end - r.start > MIN_DEAD)
      .map((r) => ({ start: r.start / total, end: r.end / total }));
  }, [morph, silences, state, total]);

  // shortcut: two rows keep near-together sparks apart; a third close tap overlaps
  // the first. Fine for a short clip, give the strip a zoom if creators stack many.
  const rows = useMemo(() => {
    const lastAt = [-Infinity, -Infinity];
    return sparks.map((s) => {
      const row = s.at - lastAt[0] > total * 0.09 ? 0 : s.at - lastAt[1] > total * 0.09 ? 1 : 0;
      lastAt[row] = s.at;
      return row;
    });
  }, [sparks, total]);

  // The needle and the played bars move every frame, outside React.
  const shareRef = useRef(shareOf);
  shareRef.current = shareOf;
  const paintRef = useRef<((t: number) => void) | null>(null);
  useEffect(() => {
    if (!showStrip) return;
    const paint = (t: number) => {
      const share = Math.min(1, Math.max(0, shareRef.current(t)));
      if (needleRef.current) needleRef.current.style.left = `${share * 100}%`;
      playedRef.current?.setAttribute('width', String(share * VIEW_W));
      sliderRef.current?.setAttribute('aria-valuenow', t.toFixed(2));
      sliderRef.current?.setAttribute('aria-valuetext', formatClock(t));
    };
    paintRef.current = paint;
    paint(playhead.get());
    const stop = playhead.subscribe(paint);
    return () => {
      paintRef.current = null;
      stop();
    };
  }, [playhead, showStrip]);
  // A new length, or a frame of Zap, moves the needle without a new subscription.
  useLayoutEffect(() => {
    paintRef.current?.(playhead.get());
  }, [shareOf, playhead]);

  const seekFromPointer = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    onSeek(((e.clientX - rect.left) / Math.max(1, rect.width)) * total);
  };

  const onSliderKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 1 : 0.1;
    const t = playhead.get();
    const next =
      e.key === 'ArrowRight' ? t + step : e.key === 'ArrowLeft' ? t - step : e.key === 'Home' ? 0 : e.key === 'End' ? total : null;
    if (next === null) return;
    e.preventDefault();
    e.stopPropagation();
    onSeek(next);
  };

  const barW = VIEW_W / STRIP_BARS;
  const wave = bars.map((level, i) => {
    const h = Math.max(2, Math.min(56, 4 + level * 56));
    return <rect key={i} x={i * barW + barW * 0.2} width={barW * 0.6} rx={barW * 0.3} y={44 - h / 2} height={h} />;
  });

  return (
    <div className="cd-deck" data-strip={showStrip ? 'true' : 'false'}>
      {showStrip ? (
        <>
          <div className="cd-transport">
            <button
              type="button"
              className="cd-play"
              aria-label={isPlaying ? 'Pause preview' : 'Play preview'}
              onClick={onTogglePlay}
            >
              <DeckIcon name={isPlaying ? 'pause' : 'play'} filled />
            </button>
            <span className="cd-time">
              {formatClock(now)} <span>/ {formatClock(shownTotal)}</span>
            </span>
            {showPads ? (
              <span className="cd-hint">
                Play, then tap <kbd>1</kbd>–<kbd>5</kbd> on the beat. Each tap lands on the nearest peak.{' '}
                <kbd>Space</kbd> plays.
              </span>
            ) : null}
            <button
              type="button"
              className="cd-btn cd-btn--line cd-btn--small cd-transport__fx"
              aria-expanded={effectsOpen}
              onClick={() => onEffects(!effectsOpen)}
            >
              <DeckIcon name="pulse" />
              {effectsOpen ? 'Hide effects' : 'Add effects'}
            </button>
          </div>

          <div className="cd-strip">
            <div
              ref={sliderRef}
              className="cd-strip__track"
              role="slider"
              tabIndex={0}
              aria-label="Playhead"
              aria-valuemin={0}
              aria-valuemax={Number(total.toFixed(2))}
              onPointerDown={(e) => {
                e.currentTarget.setPointerCapture(e.pointerId);
                seekFromPointer(e);
              }}
              onPointerMove={(e) => {
                if (e.currentTarget.hasPointerCapture(e.pointerId)) seekFromPointer(e);
              }}
              onKeyDown={onSliderKey}
            >
              <svg className="cd-wave" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} preserveAspectRatio="none" aria-hidden="true">
                <defs>
                  <pattern id="cd-hatch" width="9" height="9" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
                    <rect width="9" height="9" className="cd-hatch__fill" />
                    <rect width="2" height="9" className="cd-hatch__line" />
                  </pattern>
                  <clipPath id="cd-played">
                    <rect ref={playedRef} x="0" y="0" width="0" height={VIEW_H} />
                  </clipPath>
                </defs>
                {dead.map((r, i) => (
                  <rect
                    key={i}
                    className="cd-dead"
                    x={r.start * VIEW_W}
                    y="0"
                    width={Math.max(0, r.end - r.start) * VIEW_W}
                    height={VIEW_H}
                  />
                ))}
                <g className="cd-wave__rest">
                  {wave}
                </g>
                <g className="cd-wave__played" clipPath="url(#cd-played)">
                  {wave}
                </g>
              </svg>
              {showPads
                ? beats.map((b, i) => (
                    <i key={i} className="cd-beat" style={{ left: `${shareOf(b) * 100}%` }} aria-hidden="true" />
                  ))
                : null}
              <span ref={needleRef} className="cd-needle" aria-hidden="true" />
            </div>
            <div className="cd-sparks" hidden={!showPads}>
              {sparks.map((spark, i) => (
                <span
                  key={spark.id}
                  className="cd-spark"
                  data-pad={spark.pad}
                  data-row={rows[i]}
                  style={{ '--at': `${shareOf(spark.at) * 100}%` } as CSSProperties}
                >
                  {spark.label}
                  <button
                    type="button"
                    aria-label={`Remove ${spark.label} at ${formatClock(spark.at)}`}
                    onClick={() => onRemoveSpark(spark.id)}
                  >
                    <DeckIcon name="x" />
                  </button>
                </span>
              ))}
            </div>
          </div>
        </>
      ) : null}

      {showPads ? (
        <>
          <div className="cd-pads" role="group" aria-label="Rhythm pads">
            {PADS.map((p) => (
              <button
                key={p.pad}
                type="button"
                className="cd-pad"
                data-pad={p.pad}
                data-hit={flash === p.pad ? 'true' : undefined}
                aria-keyshortcuts={p.pad === 'split' ? `${p.key} B` : p.key}
                // Keep focus off the pad so Space still plays after a click.
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onPad(p.pad)}
              >
                <span className="cd-pad__top">
                  <kbd>{p.key}</kbd>
                  <i className="cd-pad__led" aria-hidden="true" />
                </span>
                <span>
                  <span className="cd-pad__name">
                    <DeckIcon name={p.icon} />
                    {p.name}
                  </span>
                  <span className="cd-pad__sub">{p.sub}</span>
                </span>
              </button>
            ))}
          </div>
          <p className="cd-deck__note" role="status">
            {note ?? (sparks.length === 0 ? `No pad effects yet. ${PAD_LABELS.zoom} is a good first tap.` : '')}
          </p>
        </>
      ) : null}

      {/* Without the strip, the placed effects are listed here, each with its own remove. */}
      {!showStrip && sparks.length > 0 ? (
        <ul className="cd-sparklist" aria-label="Beat effects">
          {sparks.map((spark) => (
            <li key={spark.id} data-pad={spark.pad}>
              <span>{spark.label}</span>
              <span className="cd-sparklist__at">{formatClock(spark.at)}</span>
              <button
                type="button"
                aria-label={`Remove ${spark.label} at ${formatClock(spark.at)}`}
                onClick={() => onRemoveSpark(spark.id)}
              >
                <DeckIcon name="x" />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

export default memo(BeatDeck);
