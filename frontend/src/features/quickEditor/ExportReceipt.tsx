import { useLayoutEffect, useRef, useState } from 'react';
import { EXPORT_LAMP_WORDS, exportLampNumber } from './exporter';
import type { ExportMp4Result, ExportProgress } from './exporter';
import type { ExportJob } from './exportQueue';
import { formatClock } from './timecode';
import { DeckIcon, SwitchRow } from './ui';
import './stageReceipt.css';

function ExportPlayback({ blob, saved }: { blob: Blob; saved: boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);

  useLayoutEffect(() => {
    const video = ref.current;
    if (!video) return;
    const url = URL.createObjectURL(blob);
    setFailed(false);
    video.src = url;
    return () => {
      video.pause();
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
    };
  }, [blob]);

  return (
    <figure className="st-playback">
      <video ref={ref} aria-label="Exported MP4" controls playsInline preload="metadata" hidden={failed}
        onError={() => setFailed(true)} />
      <figcaption><span role="status">
        {failed ? 'Playback unavailable here. Download the MP4 to check it.' : saved ? 'Play the exported file.' : 'Play the exported file before you download.'}
      </span></figcaption>
    </figure>
  );
}

const STEPS = [
  'Opening the file',
  EXPORT_LAMP_WORDS.preparing,
  EXPORT_LAMP_WORDS.rendering_audio,
  EXPORT_LAMP_WORDS.encoding_video,
  EXPORT_LAMP_WORDS.muxing,
  EXPORT_LAMP_WORDS.done,
];

/** The visitor's own clock, 12- or 24-hour as their locale says. */
function stampTime(at: number): string {
  return new Date(at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}

const megabytes = (result: ExportMp4Result) => `${(result.blob.size / 1024 / 1024).toFixed(1)} MB`;

type Props = {
  open: boolean;
  sampleCredit?: string;
  /** The files of this export in wall order, one job each. */
  jobs: ExportJob[];
  fps: number;
  picture: { width: number; height: number };
  /** A still of each file's own format, by file name. */
  thumbs: Readonly<Record<string, string>>;
  /** The running job's progress. */
  progress: ExportProgress | null;
  /** Finished files by file name. */
  results: Readonly<Record<string, ExportMp4Result>>;
  /** Why the export stopped before a file or between files, such as a cancel. */
  error: string | null;
  /** The person stopped it, so it is not shown as a fault. */
  cancelled: boolean;
  /** When each file was downloaded, by file name. */
  downloadedAt: Readonly<Record<string, number>>;
  /** Only a layout with a cam box can make the facecam emote. */
  hasCam: boolean;
  onCancel: () => void;
  onClose: () => void;
  onDownload: (fileName: string) => void;
  onSaveEmote: () => void;
  /** Pick the clip to edit next; `keepLook` starts it with this clip's look. */
  onNext: (keepLook: boolean) => void;
  /** The Studio's next step. It also keeps the file on its own page, so closing loses nothing. */
  onPost?: () => void;
};

export default function ExportReceipt({
  open,
  jobs,
  fps,
  picture,
  thumbs,
  progress,
  results,
  error: stopNote,
  cancelled,
  downloadedAt: downloads,
  hasCam,
  sampleCredit,
  onCancel,
  onClose,
  onDownload,
  onSaveEmote,
  onNext,
  onPost,
}: Props) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const [keepLook, setKeepLook] = useState(false);

  // Layout effect, so the dialog opens inside a view transition's snapshot.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
    if (open) setKeepLook(false);
  }, [open]);

  const several = jobs.length > 1;
  const running = jobs.some((j) => j.status === 'waiting' || j.status === 'running');
  const downloadRef = useRef<HTMLButtonElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || running || !dialog?.open) return;
    // Cancel disappears at completion. Keep any file action already in use.
    if (downloadRef.current || document.activeElement === dialog || !dialog.contains(document.activeElement)) {
      (downloadRef.current ?? titleRef.current)?.focus();
    }
  }, [open, running]);
  const finished = jobs.filter((j) => j.status === 'done' && results[j.fileName]);
  // One file keeps the single receipt: its facts, its stamp and the one main Download.
  const only = several ? null : (jobs[0] ?? null);
  const result = only ? (results[only.fileName] ?? null) : null;
  const downloadedAt = only ? (downloads[only.fileName] ?? null) : null;
  const error = stopNote ?? only?.error ?? null;
  const first = finished.length ? results[finished[0].fileName] : null;

  const current = jobs.findIndex((j) => j.status === 'running');
  // The still is the file being made, or the first file once none is.
  const thumbUrl = thumbs[jobs[Math.max(0, current)]?.fileName ?? ''] ?? null;
  const step = result ? STEPS.length : progress ? exportLampNumber(progress.phase) : 1;
  const filePercent = Math.max(0, Math.min(100, progress?.percent ?? 0));
  const settled = jobs.filter((j) => j.status !== 'waiting' && j.status !== 'running').length;
  const overall = several ? (settled * 100 + (current >= 0 ? filePercent : 0)) / jobs.length : filePercent;
  const percent = Math.round(overall);
  const ended = cancelled ? 'Export cancelled' : 'Export stopped';
  const title = several
    ? running
      ? `Making ${jobs.length} clips`
      : finished.length === jobs.length
        ? 'Your clips are ready'
        : finished.length > 0
          ? `${finished.length} of ${jobs.length} clips ready`
          : ended
    : result
      ? 'Your clip is ready'
      : running
        ? 'Making your MP4'
        : ended;
  const madeIn = finished.reduce((sum, j) => sum + results[j.fileName].elapsedMs, 0) / 1000;
  const unsaved = finished.some((j) => !downloads[j.fileName]);

  const rowNote = (job: ExportJob): string => {
    const made = results[job.fileName];
    switch (job.status) {
      case 'waiting':
        return 'Waiting';
      case 'running':
        return progress ? EXPORT_LAMP_WORDS[progress.phase] : 'Making it';
      case 'done':
        return made ? `${megabytes(made)}, made in ${(made.elapsedMs / 1000).toFixed(1)} s` : 'Made';
      case 'failed':
        return job.error ?? 'This file failed.';
      case 'cancelled':
        return 'Cancelled, not saved';
    }
  };

  return (
    <dialog
      ref={ref}
      className="cd-done"
      data-playable={result ? true : undefined}
      aria-labelledby="cd-done-title"
      onCancel={(e) => {
        e.preventDefault();
        if (running) onCancel();
        else onClose();
      }}
    >
      <div className="cd-done__body">
        {open && result ? <ExportPlayback blob={result.blob} saved={downloadedAt !== null} /> : null}
        <div className="cd-done__top">
          {result ? null : thumbUrl ? <img className="cd-done__thumb" src={thumbUrl} alt="" /> : <span className="cd-done__thumb" />}
          <div>
            <h2 id="cd-done-title" ref={titleRef} tabIndex={running ? undefined : -1} aria-live="polite" aria-atomic="true">{title}</h2>
            {several ? (
              <p>
                {jobs.length} formats, one MP4 each
                {finished.length ? ` · made on this device in ${madeIn.toFixed(1)} s` : ''}
              </p>
            ) : (
              <p>
                {only?.fileName}
                {/* The time is the export-speed baseline for the WebGL2 call; keep it on the card. */}
                {result
                  ? ` · made on this device in ${(result.elapsedMs / 1000).toFixed(1)} s${downloadedAt ? '' : ', not saved yet'}`
                  : ''}
              </p>
            )}
          </div>
        </div>

        {running ? (
          <div className="cd-done__progress">
            <div className="cd-meter" role="progressbar" aria-label="Export progress" aria-valuenow={percent} aria-valuetext={`Step ${step} of ${STEPS.length}: ${progress ? EXPORT_LAMP_WORDS[progress.phase] : STEPS[0]}`}>
              <span style={{ transform: `translateX(${percent - 100}%)` }} />
            </div>
            <p role="status">
              {several && current >= 0 ? `Clip ${current + 1} of ${jobs.length}, step` : 'Step'} {step} of {STEPS.length}:{' '}
              {progress ? EXPORT_LAMP_WORDS[progress.phase] : STEPS[0]}
            </p>
            {progress?.phase === 'encoding_video' ? (
              <p>{progress.frame} of {progress.totalFrames} frames</p>
            ) : null}
          </div>
        ) : null}

        {error ? (
          <p className={cancelled ? 'cd-done__fine' : 'qe-error'} role={cancelled ? 'status' : 'alert'}>
            {error}
          </p>
        ) : null}

        {several ? (
          <ol className="cd-files" aria-label="Files">
            {jobs.map((job) => {
              const saved = downloads[job.fileName] ?? null;
              return (
                <li key={job.fileName} className="cd-file-row" data-status={job.status}>
                  <span>
                    <b>{job.fileName}</b>
                    <small>{rowNote(job)}</small>
                    {saved ? (
                      <span className="cd-stamp">
                        <DeckIcon name="check" />
                        <span>Download requested at <time dateTime={new Date(saved).toISOString()}>{stampTime(saved)}</time>. Check Downloads to confirm.</span>
                      </span>
                    ) : null}
                  </span>
                  {job.status === 'done' && results[job.fileName] ? (
                    <button
                      type="button"
                      className="cd-btn cd-btn--line cd-btn--small"
                      onClick={() => onDownload(job.fileName)}
                    >
                      <DeckIcon name="download" />
                      {saved ? 'Download again' : 'Download'}
                      <span className="cd-sr"> {job.fileName}</span>
                    </button>
                  ) : null}
                </li>
              );
            })}
          </ol>
        ) : null}

        {several && first ? (
          <dl className="cd-facts">
            <div>
              <dt>Length</dt>
              <dd>{formatClock(first.frameCount / fps)}</dd>
            </div>
            <div>
              <dt>Files</dt>
              <dd>{finished.length}</dd>
            </div>
            <div>
              <dt>Picture</dt>
              <dd>
                {picture.width}×{picture.height}
              </dd>
            </div>
            <div>
              <dt>Sound</dt>
              <dd>{first.hasAudio ? 'AAC' : 'None'}</dd>
            </div>
          </dl>
        ) : null}

        {result ? (
          <>
            <dl className="cd-facts">
              <div>
                <dt>Length</dt>
                <dd>{formatClock(result.frameCount / fps)}</dd>
              </div>
              <div>
                <dt>Size</dt>
                <dd>{megabytes(result)}</dd>
              </div>
              <div>
                <dt>Picture</dt>
                <dd>
                  {picture.width}×{picture.height}
                </dd>
              </div>
              <div>
                <dt>Sound</dt>
                <dd>{result.hasAudio ? 'AAC' : 'No audio track'}</dd>
              </div>
            </dl>
            {downloadedAt ? (
              <p className="cd-stamp" data-testid="download-stamp">
                <DeckIcon name="check" />
                <span>Download requested at <time dateTime={new Date(downloadedAt).toISOString()}>{stampTime(downloadedAt)}</time>. Check Downloads to confirm.</span>
              </p>
            ) : null}
          </>
        ) : null}

        <div className="cd-done__actions">
          {running ? (
            <button type="button" className="cd-btn cd-btn--line" onClick={onCancel}>
              Cancel export
            </button>
          ) : null}
          {result && only ? (
            <button ref={downloadRef} type="button" className={`cd-btn ${downloadedAt ? 'cd-btn--line' : 'st-main st-main--big'}`}
              onClick={() => onDownload(only.fileName)}>
              <DeckIcon name="download" />
              {downloadedAt ? 'Download again' : 'Download MP4'}
            </button>
          ) : null}
          {onPost && !running && finished.length > 0 ? (
            <button type="button" className={`cd-btn ${unsaved ? 'cd-btn--line' : 'st-main st-main--big'}`} onClick={onPost}>Write the post</button>
          ) : null}
          {/* Once the files are downloaded, the next clip is the main thing left to do. */}
          {!running && finished.length > 0 ? (
            <div className="cd-next">
              <button type="button" className={`cd-btn ${unsaved || onPost ? 'cd-btn--line' : 'st-main st-main--big'}`}
                onClick={() => onNext(keepLook)}>
                Next clip
              </button>
              <SwitchRow label="Use this look again" checked={keepLook} onChange={setKeepLook}
                hint="Starts the next clip with this layout, crop, color and caption style. Not the cuts or words." />
            </div>
          ) : null}
          {!running ? (
            <button type="button" className="cd-btn cd-btn--ghost" onClick={onClose}>
              {onPost ? 'Close' : 'Back to the editor'}
            </button>
          ) : null}
          {result && sampleCredit && (
            <p className="cd-done__fine">Sample footage · {sampleCredit}. Include credit and describe your edits when sharing.{' '}
              <a href="/assets/media/NOTICE.txt" target="_blank" rel="noreferrer">Sources and terms</a>
            </p>
          )}
          {result && !downloadedAt ? (
            <p className="cd-done__fine">{onPost ? 'Not downloaded yet. It stays under Finish until you change the edit or close this tab.' : 'Not downloaded yet. Leaving this screen drops the file; you can export it again.'}</p>
          ) : null}
          {(result || first) && hasCam ? (
            <div className="cd-emote">
              <span className="cd-emote__px" aria-hidden="true">
                <i />
              </span>
              <span>
                <b>Save the facecam as an emote</b>
                <small>112 × 112 PNG, a common emote size</small>
              </span>
              <button type="button" className="cd-btn cd-btn--line cd-btn--small" onClick={onSaveEmote}>
                Save PNG
              </button>
            </div>
          ) : null}
          {several && !running && unsaved ? (
            <p className="cd-done__fine">Leaving this screen drops the files you have not downloaded; you can export them again.</p>
          ) : null}
        </div>
      </div>
    </dialog>
  );
}
