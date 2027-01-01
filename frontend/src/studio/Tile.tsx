import { memo, useEffect, useRef, type ReactNode } from 'react';
import { outputTimeToSourceTime, totalOutputDuration, type QuickEditorState } from '../features/quickEditor/model';
import { drawEdit } from './arrive';
import type { ClipRow } from './rows';
import { bare } from './rows';
import { SuIcon, type IconName } from './icons';

const ago = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
export function when(at: number): string {
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (minutes > -1) return 'Just now';
  if (minutes > -60) return ago.format(minutes, 'minute');
  if (minutes > -60 * 24) return ago.format(Math.round(minutes / 60), 'hour');
  return ago.format(Math.round(minutes / 60 / 24), 'day');
}
const long = (s: number) => { const all = Math.max(1, Math.round(s)); return `${Math.floor(all / 60)}:${String(all % 60).padStart(2, '0')}`; };
export const STATUS: Record<ClipRow['status'], [string, IconName]> = { look: ['Needs a look', 'warn'], ready: ['Ready', 'tick'], saved: ['Saved', 'down'], missing: ['Missing', 'search'] };
const SHAPE = { '9:16': 9 / 16, '1:1': 1, '16:9': 16 / 9 } as const;

/** The original with the edit on top, both at the same moment. The edit keeps the time; the video follows it over the cuts. */
function Player({ file, state, onEnd }: { file: File; state: QuickEditorState; onEnd: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const bar = useRef<HTMLElement>(null);
  const now = useRef({ state, onEnd, at: 0 });
  now.current.state = state;
  now.current.onEnd = onEnd;
  useEffect(() => {
    const url = URL.createObjectURL(file);
    const v = video.current!;
    v.src = url;
    // It starts silent and gets its sound at the first frame. Where the browser won't have that, it plays without.
    let quiet = false;
    const play = () => void v.play().catch((why: Error) => { if (why.name === 'NotAllowedError') quiet = v.muted = true; /* Its picture still moves with the time. */ });
    v.muted = true;
    play();
    let last = performance.now();
    let frame = 0;
    const tick = (t: number) => {
      frame = requestAnimationFrame(tick);
      const past = Math.min(0.25, (t - last) / 1000);
      last = t;
      if (v.readyState < 2 || v.seeking) return;
      const { state: edit } = now.current;
      const total = totalOutputDuration(edit);
      const at = now.current.at += past;
      if (at >= total) { cancelAnimationFrame(frame); now.current.onEnd(); return; }
      const m = outputTimeToSourceTime(edit, at);
      if (Math.abs(v.currentTime - m.sourceTime) > 0.25) v.currentTime = m.sourceTime;
      v.muted = quiet || Boolean(m.segment?.muted);
      if (m.isFrozen) v.pause();
      else {
        const soon = outputTimeToSourceTime(edit, Math.min(total, at + 0.1));
        if (soon.segmentIndex === m.segmentIndex) v.playbackRate = Math.min(8, Math.max(0.1, (soon.sourceTime - m.sourceTime) / 0.1));
        if (v.paused) play();
      }
      if (canvas.current) drawEdit(canvas.current, v, edit, at, canvas.current.clientHeight * Math.min(2, devicePixelRatio));
      if (bar.current) bar.current.style.scale = `${at / total} 1`;
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); v.pause(); v.removeAttribute('src'); v.load(); URL.revokeObjectURL(url); };
  }, [file]);
  return <><video ref={video} playsInline preload="auto" /><i className="t-in" style={{ aspectRatio: SHAPE[state.aspect] }}><canvas ref={canvas} /></i><i ref={bar} className="t-run" /></>;
}

/** The wide clip with the edit over it, the way one comes out of the other. Pressing it plays it here. */
export function Picture({ row, playing, onPlay, onEnd }: { row: ClipRow; playing: { file: File; state: QuickEditorState } | null; onPlay: (row: ClipRow) => void; onEnd: () => void }) {
  const lost = !row.found;
  return (
    <button type="button" className="t-pic" data-lost={lost || undefined} aria-label={`${playing ? 'Stop' : lost ? 'Find the video for' : 'Play'} ${bare(row.name)}`} onClick={() => onPlay(row)}>
      {playing ? <Player file={playing.file} state={playing.state} onEnd={onEnd} /> : (
        <>
          {row.wide ? <img className="t-wide" src={row.wide} alt="" draggable={false} decoding="async" /> : null}
          {row.tall ? <i className="t-in" key={row.tall} data-new={(row.shelf?.drawn ?? 0) > Date.now() - 2000 || undefined} style={{ aspectRatio: SHAPE[row.aspect] }}><img src={row.tall} alt="" draggable={false} decoding="async" /></i> : null}
        </>
      )}
      <span className="t-go"><SuIcon name={playing ? 'pause' : lost ? 'search' : 'play'} size={18} />{lost && !playing ? 'Find the video' : null}</span>
      {lost && !playing ? null : <span className="t-len">{long(row.duration)}</span>}
    </button>
  );
}

export const Tile = memo(function Tile({ row, on, from, job, playing, disabled, onPick, onPlay, onEnd, onOpen, onBin, children }: {
  row: ClipRow; on: boolean; /** Its look is being copied. */ from: boolean; /** Its file is on the way. */ job?: 'waiting' | 'running'; playing: { file: File; state: QuickEditorState } | null; disabled: boolean;
  onPick: (key: string, on: boolean, shift: boolean) => void; onPlay: (row: ClipRow) => void; onEnd: () => void; onOpen: (row: ClipRow) => void; onBin: (key: string) => void;
  /** The question before it is deleted, in place of its bin. */
  children?: ReactNode;
}) {
  const name = bare(row.name);
  const [word, icon] = STATUS[row.status];
  const [first, ...more] = row.needs;
  return (
    <li className="card" data-key={row.key} data-on={on || undefined} data-from={from || undefined}>
      <div className="t-box">
        <Picture row={row} playing={playing} onPlay={onPlay} onEnd={onEnd} />
        {from ? <span className="t-from"><SuIcon name="copy" size={15} />From</span> : (
          <label className="t-tick"><input type="checkbox" checked={on} aria-label={`Choose ${name}`} onChange={() => {}} onClick={(e) => onPick(row.key, !on, e.shiftKey)} /><span><SuIcon name="tick" size={15} /></span></label>
        )}
      </div>
      <div className="t-foot">
        <button type="button" className="open" disabled={disabled} title={`Open ${row.name} in the editor`} onClick={() => onOpen(row)}>
          <b>{name}</b><SuIcon name="chev" size={16} />
          <span className="meta"><span className="st" data-st={job ?? row.status}><SuIcon name={job ? 'down' : icon} size={14} />{job ? { waiting: 'Waiting to save', running: 'Saving' }[job] : row.status === 'look' && first ? `${first.title}${more.length ? `, and ${more.length} more` : ''}` : row.status === 'saved' && !row.found ? 'Saved. Its video is missing' : word}</span><span className="t-when">{when(row.savedAt)}</span></span>
        </button>
        {children ? null : <button type="button" className="su-ib" aria-label={`Delete the edit for ${name}`} title="Delete this edit" data-bin={row.key} onClick={() => onBin(row.key)}><SuIcon name="trash" size={17} /></button>}
      </div>
      {children}
    </li>
  );
});
