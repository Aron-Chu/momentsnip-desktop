import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, RefObject } from 'react';
import { getOutputDimensions, totalOutputDuration } from './model';
import type { QuickEditorState } from './model';
import type { SafeZoneIssue } from './deck';
import { boxWords } from './formats';
import type { PlacedBox } from './formats';
import { usePlayheadTime } from './playhead';
import type { PlayheadStore } from './playhead';
import { stageClock } from './stageFrame';
import { StageIcon } from './StageIcons';

type Props = {
  open: boolean;
  state: QuickEditorState;
  /** The editor's own preview: the review shows exactly what it draws. */
  previewRef: RefObject<HTMLCanvasElement | null>;
  videoEl: HTMLVideoElement | null;
  playhead: PlayheadStore;
  isPlaying: boolean;
  isSample: boolean;
  fileName: string;
  trackInfo?: string;
  /** False when this browser has said it can't make the MP4, with what it said. */
  cannotMake: string | null;
  /** Boxes the layout uses that nobody has placed: the file would show the wrong part of the picture. */
  missing: readonly PlacedBox[];
  /** Something an app may cover. Worth a look, never in the way. */
  issue: SafeZoneIssue | null;
  onFixIssue: (() => void) | null;
  /** Goes to the box; `onConfirm` says it is right as it is. */
  onPlace: () => void;
  onConfirm: () => void;
  onTogglePlay: () => void;
  onSeek: (t: number) => void;
  onClose: () => void;
  onMake: (includeCaptions: boolean, smaller?: boolean) => void;
  onSubtitles: (format: 'srt' | 'vtt') => void;
};

function ReviewClock({ playhead }: { playhead: PlayheadStore }) {
  return <span className="st-time">{stageClock(usePlayheadTime(playhead, 0.1))}</span>;
}

/**
 * Review: the edit, large, before anything is made. Play and scrub here move the
 * same playhead as the editor. Make MP4 starts the real export; nothing is made
 * or saved before it.
 */
export default function StageReview({
  open,
  state,
  previewRef,
  videoEl,
  playhead,
  isPlaying,
  isSample,
  fileName,
  trackInfo,
  cannotMake,
  missing,
  issue,
  onFixIssue,
  onPlace,
  onConfirm,
  onTogglePlay,
  onSeek,
  onClose,
  onMake,
  onSubtitles,
}: Props) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const seekRef = useRef<HTMLInputElement | null>(null);
  const titleId = useId();
  const checksId = useId();
  const [moreOpen, setMoreOpen] = useState(false);
  const total = Math.max(0.1, totalOutputDuration(state));
  const { width, height } = getOutputDimensions(state.aspect);
  const blocked = Boolean(cannotMake) || missing.length > 0;
  const makeRef = useRef<HTMLButtonElement | null>(null);
  const captioned = state.captions.enabled && state.captions.lines.some((l) => l.text.trim());

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    if (!open) setMoreOpen(false);
  }, [open]);

  // Answering a check takes its buttons away, so the focus goes on to the main action.
  const answered = useRef(false);
  useEffect(() => {
    if (!answered.current) return;
    answered.current = false;
    makeRef.current?.focus();
  }, [missing, issue]);

  // The big frame copies the preview after each move of the playhead and each new video frame.
  useEffect(() => {
    if (!open) return;
    let frame = 0;
    const copy = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        const from = previewRef.current;
        const to = canvasRef.current;
        if (!from || !to || from.width === 0) return;
        if (to.width !== from.width || to.height !== from.height) {
          to.width = from.width;
          to.height = from.height;
        }
        to.getContext('2d')?.drawImage(from, 0, 0);
      });
    };
    const place = (t: number) => {
      const seek = seekRef.current;
      if (seek && document.activeElement !== seek) seek.value = String(t);
      seek?.style.setProperty('--st-progress', `${(t / total) * 100}%`);
      seek?.setAttribute('aria-valuetext', stageClock(t));
      copy();
    };
    place(playhead.get());
    const stop = playhead.subscribe(place);
    videoEl?.addEventListener('seeked', copy);
    videoEl?.addEventListener('loadeddata', copy);
    return () => {
      stop();
      videoEl?.removeEventListener('seeked', copy);
      videoEl?.removeEventListener('loadeddata', copy);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [open, previewRef, playhead, videoEl, total, state]);

  const what = isSample ? 'sample' : 'preview';

  return (
    <dialog
      ref={ref}
      className="st-review"
      aria-labelledby={titleId}
      onClose={onClose}
      onKeyDown={(e) => {
        // Space plays and pauses here as it does in the editor, except on a control that uses it.
        if (e.code !== 'Space') return;
        const target = e.target as HTMLElement;
        if (target.closest('button, input, select, textarea, a')) return;
        e.preventDefault();
        onTogglePlay();
      }}
    >
      <div className="st-review__top">
        <strong id={titleId}>{isSample ? 'Review the sample' : 'Review'}</strong>
        <button type="button" className="st-round" aria-label="Close" onClick={() => ref.current?.close()}>
          <StageIcon name="close" />
        </button>
      </div>
      <canvas
        ref={canvasRef}
        className="st-review__frame"
        role="img"
        aria-label={`${fileName}, as the ${width} × ${height} clip will show`}
        style={{ aspectRatio: `${width} / ${height}` } as CSSProperties}
      />
      <div className="st-review__bar">
        <button
          type="button"
          className="st-play"
          aria-label={isPlaying ? `Pause ${what}` : `Play ${what}`}
          onClick={onTogglePlay}
        >
          <StageIcon name={isPlaying ? 'pause' : 'play'} />
        </button>
        <ReviewClock playhead={playhead} />
        <input
          ref={seekRef}
          type="range"
          className="st-range"
          aria-label="Review playhead"
          min={0}
          max={total}
          step={0.01}
          defaultValue={0}
          onChange={(e) => onSeek(Number(e.target.value))}
        />
        <span className="st-time">{stageClock(total)}</span>
      </div>
      <dl className="st-review__facts">
        <div>
          <dt>Picture</dt>
          <dd>
            {width} × {height}, {state.fps} fps
          </dd>
        </div>
        <div>
          <dt>Captions</dt>
          <dd>{captioned ? 'Burned in' : 'None'}</dd>
        </div>
      </dl>
      {trackInfo ? <p className="st-note" role="status">{trackInfo}</p> : null}
      <div className="st-checks" id={checksId} role="status">
        {blocked ? (
          <section className="st-check" data-kind="stop" aria-label="Stops the export">
            <h3>Stops the export</h3>
            {cannotMake ? (
              <p className="qe-error" role="alert">
                {cannotMake}
              </p>
            ) : null}
            {missing.length > 0 ? (
              <>
                <p>
                  The {boxWords(missing)} {missing.length === 2 ? 'aren’t' : 'isn’t'} placed yet, so this layout may show
                  the wrong part of the picture.
                </p>
                <div className="st-check__actions">
                  <button type="button" className="st-quiet" onClick={onPlace}>
                    Place the {missing.length === 2 ? 'boxes' : boxWords(missing)}
                  </button>
                  <button
                    type="button"
                    className="st-quiet"
                    onClick={() => {
                      answered.current = true;
                      onConfirm();
                    }}
                  >
                    {missing.length === 2 ? 'They’re right as they are' : 'It’s right as it is'}
                  </button>
                </div>
              </>
            ) : null}
          </section>
        ) : null}
        {issue ? (
          <section className="st-check" aria-label="Worth a look">
            <h3>Worth a look</h3>
            <p>
              {issue.what} may sit under an app&rsquo;s {issue.band}. You can export anyway.
            </p>
            {onFixIssue ? (
              <div className="st-check__actions">
                <button
                  type="button"
                  className="st-quiet"
                  onClick={() => {
                    answered.current = true;
                    onFixIssue();
                  }}
                >
                  Move it in
                </button>
              </div>
            ) : null}
          </section>
        ) : null}
        {!blocked && !issue ? <p className="st-check__ready">Ready to export.</p> : null}
      </div>
      <div className="st-review__actions">
        <button
          type="button"
          className="st-main"
          ref={makeRef}
          disabled={blocked}
          aria-describedby={blocked ? checksId : undefined}
          onClick={() => onMake(true)}
        >
          <StageIcon name="save" />
          Make MP4
        </button>
        <button
          type="button"
          className="st-quiet"
          aria-expanded={moreOpen}
          onClick={() => setMoreOpen((v) => !v)}
        >
          Other files
        </button>
      </div>
      {moreOpen ? (
        <ul className="st-review__more" aria-label="Other files">
          {captioned ? (
            <li>
              <button type="button" disabled={blocked} onClick={() => onMake(false)}>
                <b>MP4 without captions</b>
                <small>The same clip with no words on it</small>
              </button>
            </li>
          ) : null}
          <li>
            <button type="button" disabled={blocked} onClick={() => onMake(captioned, true)}>
              <b>Smaller MP4</b>
              <small>A lower bitrate for a quicker upload</small>
            </button>
          </li>
          {captioned ? (
            <>
              <li>
                <button type="button" onClick={() => onSubtitles('srt')}>
                  <b>Captions as .srt</b>
                  <small>Plain subtitle file most video tools read</small>
                </button>
              </li>
              <li>
                <button type="button" onClick={() => onSubtitles('vtt')}>
                  <b>Captions as .vtt</b>
                  <small>For web players</small>
                </button>
              </li>
            </>
          ) : null}
        </ul>
      ) : null}
      <p className="st-review__fine">The MP4 is made in this browser. Your video isn&rsquo;t uploaded.</p>
    </dialog>
  );
}
