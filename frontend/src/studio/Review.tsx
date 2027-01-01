import { useLayoutEffect, useRef } from 'react';
import { clips, tally } from './batch';
import type { CheckRow } from './checks';
import { SuIcon } from './icons';
import { bare, type ClipRow } from './rows';
import { Picture } from './Tile';
import type { Wall } from './useWall';

/** What a press here can put right. The rest need the editor. */
const HERE = new Set(['clear', 'quiet', 'loudness', 'captions', 'rate', 'size', 'opening']);

/** One clip after another, at the thing to look at. Leaving goes back to the same clips, still chosen, at the same place. */
export default function Review({ wall, onOpen, onFind }: { wall: Wall; onOpen: (row: ClipRow) => void; onFind: () => void }) {
  const review = wall.review!;
  const { keys, at } = review;
  const head = useRef<HTMLHeadingElement>(null);
  // Every step starts at its heading, so a screen reader says which clip it is.
  useLayoutEffect(() => { head.current?.focus({ preventScroll: true }); }, [at]);
  const back = <button type="button" className="su-tb rv-back" onClick={wall.endReview}><SuIcon name="chev" size={17} />Back to your clips</button>;
  const row = wall.rows.find((r) => r.key === keys[at]);
  // A press that puts something right takes its own button away, so the keyboard moves to what comes next.
  const root = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    if (document.activeElement !== document.body) return;
    (root.current?.querySelector<HTMLElement>('.rv-side li .sec, .rv-do button') ?? head.current)?.focus({ preventScroll: true });
  }, [row?.status, row?.print, wall.did]);

  if (!row) {
    const mine = wall.rows.filter((r) => keys.includes(r.key));
    const { ready, look } = tally(mine.map((r) => r.status));
    return (
      <section className="review rv-end" aria-label="Review">
        {back}
        <h1 ref={head} tabIndex={-1}>{look ? `${clips(look)} still ${look === 1 ? 'needs' : 'need'} a look` : 'That’s all of them'}</h1>
        <p className="lead">{ready ? `${clips(ready)} ${ready === 1 ? 'is' : 'are'} ready to save.` : 'Nothing here is waiting to be saved.'}</p>
        <div className="row">
          {ready ? <button type="button" className="pri" onClick={() => { void wall.save(mine.filter((r) => r.status === 'ready')); wall.endReview(); }}><SuIcon name="down" />Save {ready === 1 ? 'it' : `the ${ready} ready ones`}</button> : null}
          {look ? <button type="button" className={ready ? 'sec' : 'pri'} onClick={() => wall.startReview(mine.filter((r) => r.status === 'look'))}>Look at {look === 1 ? 'it' : 'them'} again</button> : null}
        </div>
      </section>
    );
  }

  const name = bare(row.name);
  const ok = row.status === 'ready' || row.status === 'saved';
  const fix = (f: NonNullable<CheckRow['fix']>) => {
    if (HERE.has(f.id)) { void wall.fix(row, f.id); return; }
    wall.setFixing({ key: row.key, fix: f });
    onOpen(row);
  };
  return (
    <section className="review" aria-label="Review" ref={root}>
      <div className="rv-top">{back}<p>{at + 1} of {keys.length}</p></div>
      <div className="rv-pic"><Picture row={row} playing={wall.playing?.key === row.key ? wall.playing : null} onPlay={(r) => (r.found ? void wall.play(r) : onFind())} onEnd={wall.stopPlaying} /></div>
      <div className="rv-side">
        <h1 ref={head} tabIndex={-1}>{name}</h1>
        {ok ? <p className="rv-ok"><SuIcon name="tick" size={20} />{row.status === 'saved' ? 'It’s saved.' : 'It’s ready to save.'}</p>
          : row.status === 'missing' ? <p className="lead">Its video isn’t where it was. Your edit is safe.</p> : null}
        {!ok && row.status !== 'missing' ? (
          <ul>
            {row.needs.map((need) => (
              <li key={need.id}><SuIcon name="warn" size={20} /><span><b>{need.title}</b>{need.note}</span>{need.fix ? <button type="button" className="sec sm" onClick={() => fix(need.fix!)}>{HERE.has(need.fix.id) ? need.fix.label : 'Open in the editor'}</button> : null}</li>
            ))}
          </ul>
        ) : null}
        <div className="row rv-do">
          {row.status === 'missing' ? <button type="button" className="pri" onClick={onFind}>Find the video</button> : null}
          {ok ? <button type="button" className="pri" onClick={() => wall.step(1)}>{at + 1 < keys.length ? 'Next clip' : 'Finish'}</button>
            : <>{row.status === 'look' ? <button type="button" className="sec" onClick={() => void wall.fine(row)}>It’s fine as it is</button> : null}<button type="button" className="su-tb" onClick={() => wall.step(1)}>Skip</button></>}
          {at > 0 ? <button type="button" className="su-tb" onClick={() => wall.step(-1)}>Go back one</button> : null}
          <button type="button" className="su-tb" onClick={() => onOpen(row)}>Open the clip</button>
        </div>
      </div>
    </section>
  );
}
