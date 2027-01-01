import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ExportMp4Result, ExportProgress } from '../features/quickEditor/exporter';
import type { ExportJob } from '../features/quickEditor/exportQueue';
import { inDesktop, TAB, WHO } from '../features/quickEditor/here';
import { keepsLoading, wakes } from '../features/quickEditor/SourceVideo';
import { landedWords, LandedActions, useLanded } from '../beta/Landed';
import { SuIcon } from './icons';
import { secondsText } from './post';

const DOING: Record<ExportProgress['phase'], string> = {
  preparing: 'Getting ready', rendering_audio: 'Mixing the sound', encoding_video: 'Drawing the picture', muxing: 'Putting the file together', done: 'Done',
};
export const megabytes = (bytes: number): string => `${(bytes / 1024 / 1024).toFixed(bytes < 10 * 1024 * 1024 ? 1 : 0)} MB`;

function Plays({ blob, label }: { blob: Blob; label: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const video = ref.current;
    if (!video) return;
    const url = URL.createObjectURL(blob);
    setFailed(false);
    // An iPhone would show a black box until it's played.
    const rest = wakes(video);
    const stop = keepsLoading(video, url, setFailed);
    return () => { stop(); rest(); video.pause(); video.removeAttribute('src'); video.load(); URL.revokeObjectURL(url); };
  }, [blob]);
  return <>
    {failed ? <p className="fin-none" role="status">{WHO} can’t play the file here. {inDesktop ? 'Open it from the folder to check it.' : 'Open it from your downloads to check it.'}</p> : null}
    <video ref={ref} aria-label={label} controls playsInline preload="auto" style={failed ? { display: 'none' } : undefined} />
  </>;
}

/** The end of a video: how far along it is, then the finished file playing, where it went, and the one next step. */
export default function Finish({ open, job, fps, picture, thumb, progress, result, error, cancelled, hasCam, onCancel, onClose, onDownload, onAgain, onPost, onSaveEmote, onNext }: {
  open: boolean; job: ExportJob | null; fps: number; picture: { width: number; height: number }; thumb: string | null;
  progress: ExportProgress | null; result: ExportMp4Result | null; error: string | null; cancelled: boolean;
  /** Only a layout with a camera box can make the camera picture into an emote. */
  hasCam: boolean;
  onCancel: () => void; onClose: () => void; onDownload: () => void; onAgain: () => void; onPost: () => void; onSaveEmote: () => void;
  /** Pick the clip to edit next; true starts it with this clip's look. */
  onNext: (keepLook: boolean) => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  // Only Desktop can say what became of the file.
  const landed = useLanded();
  const lost = landed?.state === 'lost';
  const running = job?.status === 'waiting' || job?.status === 'running';
  // Cancel goes away when the file is done, so the next step takes the keyboard.
  useEffect(() => { if (open && !running) next.current?.focus(); }, [open, running]);
  const percent = Math.round(Math.max(0, Math.min(100, progress?.percent ?? 0)));
  const [title, line] = running ? ['Making your video', `Keep this ${TAB} open. It is made on this device, and nothing is uploaded.`]
    : result && landed ? landedWords(landed)
    : result ? ['Your video is ready', 'It goes to your downloads. If your browser asks first, choose Download.']
      : cancelled ? ['You stopped it', 'Nothing was saved. Your edit is just as you left it.']
        : ['The video wasn’t made', error ?? job?.error ?? 'Something stopped it before the end. Your edit is just as you left it.'];
  return (
    <dialog ref={ref} className="fin" aria-labelledby="fin-title" data-state={running ? 'making' : result ? 'done' : 'stopped'}
      onCancel={(e) => { e.preventDefault(); if (running) onCancel(); else onClose(); }}>
      {result ? <div className="fin-pic"><Plays blob={result.blob} label="Your finished video" /></div>
        : running && thumb ? <div className="fin-pic"><img src={thumb} alt="" /></div> : null}
      <div className="fin-side">
        <h2 id="fin-title">{title}</h2>
        <p className="lead" role={!running && (result ? lost : !cancelled) ? 'alert' : undefined}>{line}</p>
        {running ? (
          <>
            <div className="fin-bar" role="progressbar" aria-label="Making your video" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}><i style={{ transform: `scaleX(${percent / 100})` }} /></div>
            <p className="fin-now"><span>{progress ? DOING[progress.phase] : 'Getting ready'}</span><b>{percent}%</b></p>
            <div className="fin-do"><button type="button" className="sec" autoFocus onClick={onCancel}>Stop</button></div>
          </>
        ) : result ? (
          <>
            <p className="fin-file"><b>{landed?.name || job?.fileName}</b><span>{secondsText(result.durationUs / 1_000_000)} s long, {picture.width} × {picture.height}, {fps} frames a second, {megabytes(result.blob.size)}{result.hasAudio ? '' : ', no sound'}</span></p>
            <div className="fin-do">
              {lost ? <button ref={next} type="button" className="pri" onClick={onDownload}><SuIcon name="down" size={18} />Save it again</button> : null}
              <button ref={lost ? undefined : next} type="button" className={lost ? 'sec' : 'pri'} onClick={onPost}><SuIcon name="send" size={18} />Write the post</button>
              {landed?.id != null ? <LandedActions id={landed.id} />
                : landed ? null : <button type="button" className="sec" onClick={onDownload}><SuIcon name="down" size={18} />Save it again</button>}
            </div>
            <details className="more">
              <summary>What else you can do<SuIcon name="chev" size={16} /></summary>
              <div className="fin-more">
                {landed && !lost ? <button type="button" className="sec sm" onClick={onDownload}>Save another copy</button> : null}
                <button type="button" className="sec sm" onClick={() => onNext(true)}>Next clip, same look</button>
                <button type="button" className="sec sm" onClick={() => onNext(false)}>Next clip</button>
                {hasCam ? <button type="button" className="sec sm" onClick={onSaveEmote}>Save the camera picture as an emote</button> : null}
              </div>
            </details>
          </>
        ) : <div className="fin-do"><button ref={next} type="button" className="pri" onClick={onAgain}>Try again</button></div>}
        {running ? null : <button type="button" className="su-ib fin-x" aria-label="Close" onClick={onClose}><SuIcon name="x" size={18} /></button>}
      </div>
    </dialog>
  );
}
