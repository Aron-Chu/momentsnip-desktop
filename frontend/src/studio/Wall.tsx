import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { inDesktop } from '../features/quickEditor/here';
import { lookFilter, lookTints, LOOK_ROWS } from '../features/quickEditor/fx/catalog';
import type { OutputAspect } from '../features/quickEditor/model';
import { canPickFolder, pickFolder } from './arrive';
import { arrivalWords, clips, going, jobWords, tallyWords, type SaveJob } from './batch';
import { SuIcon, type IconName } from './icons';
import { bare, type ClipRow } from './rows';
import { clearList, setFolder, stopAll, stopOne } from './saveQueue';
import type { BarMode, Wall } from './useWall';

const SHAPES: ReadonlyArray<[OutputAspect, string, string]> = [['9:16', 'Tall', '9 / 16'], ['1:1', 'Square', '1'], ['16:9', 'Wide', '16 / 9']];
const of = (rows: readonly ClipRow[], status: ClipRow['status']) => rows.filter((r) => r.status === status);
const findLabel = (n: number) => (n === 1 ? 'Find the video' : `Find ${n} videos`);

/** Where every clip stands, and the way on for each kind. It keeps its place while clips are chosen, when the bar has the buttons. */
export function Strip({ wall, onFind }: { wall: Wall; onFind: () => void }) {
  const { all, rows, chosen, copying } = wall;
  const quiet = Boolean(chosen.length || copying);
  const free = of(rows, 'ready').filter((r) => !wall.onWay(r));
  const lost = rows.filter((r) => !r.found).length;
  return (
    <div className="strip">
      <p><b>{clips(all.all)}</b> <span>{tallyWords({ ...all, missing: lost }, false)}</span></p>
      <div className="row" data-away={quiet || undefined}>
        {free.length ? <button type="button" className="sec sm" disabled={quiet} onClick={() => void wall.save(free)}><SuIcon name="down" size={16} />{free.length === 1 ? 'Save the ready one' : `Save the ${free.length} ready ones`}</button> : null}
        {all.look ? <button type="button" className="sec sm" disabled={quiet} onClick={() => wall.startReview(of(rows, 'look'))}><SuIcon name="eye" size={16} />Review {all.look}</button> : null}
        {lost ? <button type="button" className="sec sm" disabled={quiet} onClick={onFind}><SuIcon name="search" size={16} />{findLabel(lost)}</button> : null}
      </div>
    </div>
  );
}

/* ---------- The bar ---------- */

function Tool({ id, icon, name, onClick }: { id: string; icon: IconName; name: string; onClick: () => void }) {
  return <button type="button" className="su-tb" data-tool={id} onClick={onClick}><SuIcon name={icon} size={17} />{name}</button>;
}

/**
 * One bar for the chosen clips. Undo, how many are chosen and Save keep their places, and what is
 * between them changes. The main button always says the next thing there is to do.
 */
function Bar({ wall, open, hidden, others, onFind, onOpen, onDelete }: { wall: Wall; /** The clip that is open now. */ open?: string; /** Chosen, but not on screen because of the filter. */ hidden: number; /** The clips on screen that could get the look. */ others: readonly string[]; onFind: () => void; onOpen: (row: ClipRow) => void; onDelete: () => Promise<void> }) {
  const { bar, setBar, copying, setCopying, chosen, some } = wall;
  const root = useRef<HTMLDivElement>(null);
  const moved = useRef<BarMode | null>(null);
  const shown = useRef(bar);
  const [deleting, setDeleting] = useState(false);
  const to = (next: BarMode) => { moved.current = bar; setBar(next); };
  const back = () => {
    if (copying) { wall.choose([copying.from]); setCopying(null); }
    to('main');
  };
  // Into what just opened, and back out to the button that opened it.
  useLayoutEffect(() => {
    const from = moved.current;
    moved.current = null;
    const before = shown.current;
    shown.current = bar;
    // The question went away by itself, maybe with the button that held the keyboard.
    if (!from) { if (before !== bar && document.activeElement === document.body) root.current?.querySelector<HTMLElement>(`[data-tool="${before}"]`)?.focus({ preventScroll: true }); return; }
    root.current?.querySelector<HTMLElement>(bar === 'main' ? `[data-tool="${from}"]` : '[data-first]')?.focus({ preventScroll: true });
  }, [bar]);
  const esc = useRef(back);
  esc.current = back;
  useEffect(() => {
    if (bar === 'main') return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || document.querySelector('dialog[open]')) return;
      e.preventDefault();
      esc.current();
    };
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, [bar]);

  const n = chosen.length;
  if (bar === 'bin') return (
    <div className="b-bar" data-mode="bin" ref={root} role="group" aria-label={n === 1 ? 'Delete this edit?' : `Delete ${n} edits?`}>
      <p className="b-ask"><b>Delete {n === 1 ? 'this edit' : `${n} edits`}?</b> {hidden ? `${hidden === n ? (n === 1 ? 'It isn’t' : 'They aren’t') : `${hidden} of them ${hidden === 1 ? 'isn’t' : 'aren’t'}`} shown right now. ` : ''}{open && chosen.some((r) => r.key === open) ? (n === 1 ? 'It’s open now, so it closes too. ' : 'The open clip closes too. ') : ''}{n === 1 ? 'Its' : 'Their'} post text goes too. Your originals and saved videos stay. This can’t be undone.</p>
      <button type="button" className="sec b-del" disabled={deleting} onClick={() => { setDeleting(true); void onDelete().finally(() => setDeleting(false)); }}>Delete {n}</button>
      <button type="button" className="sec b-keep" data-first disabled={deleting} onClick={back}>Keep {n === 1 ? 'it' : 'them'}</button>
    </div>
  );

  // A saved clip can have lost the video it came from too, and can't be saved again without it.
  const lost = chosen.filter((r) => !r.found).length;
  const middle: Record<Exclude<BarMode, 'bin'>, ReactNode> = {
    main: (
      <>
        {some.look && some.ready ? <Tool id="review" icon="eye" name={`Review ${some.look}`} onClick={() => wall.startReview(of(chosen, 'look'))} /> : null}
        {lost && some.ready + some.look ? <Tool id="find" icon="search" name={findLabel(lost)} onClick={onFind} /> : null}
        {n === 1 ? <Tool id="open" icon="pen" name="Edit" onClick={() => onOpen(chosen[0])} /> : null}
        <Tool id="shape" icon="layout" name="Shape" onClick={() => to('shape')} />
        <Tool id="color" icon="color" name="Color" onClick={() => to('color')} />
        <Tool id="quiet" icon="cut" name="Cut the quiet" onClick={() => void wall.batch('Quiet cut', { kind: 'quiet' })} />
        {n === 1 ? <Tool id="look" icon="copy" name="Copy this look" onClick={() => { setCopying({ from: chosen[0].key, travels: { framing: true, captions: true } }); wall.choose([]); to('look'); }} /> : null}
        <Tool id="bin" icon="trash" name="Delete" onClick={() => to('bin')} />
      </>
    ),
    shape: SHAPES.map(([aspect, name, ratio]) => (
      <button key={aspect} type="button" className="su-tb" aria-pressed={n > 0 && chosen.every((r) => r.aspect === aspect)} onClick={() => void wall.batch(`${name} shape`, { kind: 'shape', aspect })}><i className="b-shape" style={{ aspectRatio: ratio }} />{name}</button>
    )),
    color: LOOK_ROWS.map(([look, name]) => {
      const still = chosen[0]?.wide;
      return (
        <button key={look} type="button" className="su-tb" aria-pressed={n > 0 && chosen.every((r) => r.color === look)} onClick={() => void wall.batch(look === 'none' ? 'Color look taken off' : `${name} color`, { kind: 'color', look })}>
          <i className="b-look">{still ? <img src={still} alt="" style={{ filter: lookFilter(look) }} /> : null}{lookTints(look).map((t) => <i key={t.color} style={{ background: t.color, opacity: t.alpha, mixBlendMode: t.mode as 'lighten' }} />)}</i>{name}
        </button>
      );
    }),
    look: copying ? (
      <>
        {([['framing', 'Shape and layout'], ['captions', 'Caption style']] as const).map(([id, name]) => (
          <label key={id} className="b-tick"><input type="checkbox" checked={copying.travels[id]} onChange={(e) => setCopying({ ...copying, travels: { ...copying.travels, [id]: e.target.checked } })} />{name}</label>
        ))}
        {others.some((k) => !wall.picked.has(k)) ? <button type="button" className="su-tb" onClick={() => wall.choose(others)}>Choose all the others</button> : null}
      </>
    ) : null,
  };

  const free = of(chosen, 'ready').filter((r) => !wall.onWay(r));
  const coming = chosen.some((r) => wall.onWay(r));
  const [label, run, icon]: [string, () => void, IconName] = copying ? [`Copy to ${n}`, () => { moved.current = null; void wall.pasteLook(); }, 'copy']
    : free.length ? [`Save ${free.length}`, () => void wall.save(free), 'down']
      : some.look ? [`Review ${some.look}`, () => wall.startReview(of(chosen, 'look')), 'eye']
        : lost ? [findLabel(lost), onFind, 'search']
          : coming ? ['Saving', () => {}, 'down'] : ['Save again', () => void wall.save(chosen, true), 'down'];
  const source = copying && wall.rows.find((r) => r.key === copying.from);
  return (
    <div className="b-bar" data-mode={bar} ref={root} role="group" aria-label={copying ? 'Copy this look' : 'For the clips you chose'}>
      <div className="b-n">
        {bar === 'main' ? <button type="button" className="su-ib" aria-label="Choose none" title="Choose none" onClick={() => wall.chooseNone()}><SuIcon name="x" size={18} /></button>
          : <button type="button" className="su-ib b-back" data-first aria-label="Back" title="Back" onClick={back}><SuIcon name="chev" size={18} /></button>}
        <button type="button" className="su-ib" aria-label="Undo" title="Undo" disabled={!wall.canUndo()} onClick={() => void wall.undo()}><SuIcon name="undo" size={18} /></button>
        <p>
          <b>{copying ? (n ? `${n} selected` : 'Choose the clips') : `${n} selected`}</b>
          <small>{source ? `Look from “${bare(source.name)}”` : [n > 1 ? tallyWords({ ...some, missing: lost }, false) : '', hidden ? `${hidden} not shown here` : ''].filter(Boolean).join('. ') || bare(chosen[0]?.name ?? '')}</small>
        </p>
      </div>
      <div className="b-mid" key={bar}>{middle[bar as Exclude<BarMode, 'bin'>]}</div>
      <div className="b-end">
        <button type="button" className="pri" disabled={copying ? !n || !(copying.travels.framing || copying.travels.captions) : false} aria-disabled={label === 'Saving' || undefined} onClick={run}><SuIcon name={icon} size={18} />{label}</button>
      </div>
    </div>
  );
}

/* ---------- What is on its way in or out ---------- */

const JOB: Record<SaveJob['status'], string> = { waiting: 'Waiting', running: 'Saving', done: 'Saved', failed: 'Didn’t save', stopped: 'Not started' };

function Tray({ wall, up }: { wall: Wall; /** The bar is showing, so a list with nothing left to do makes room for it. */ up: boolean }) {
  const { arriving, arrived, setArrived, saving } = wall;
  const { jobs, percent, folder } = saving;
  const [open, setOpen] = useState(false);
  const busy = going(jobs);
  const done = jobs.filter((j) => j.status === 'done').length;
  const failed = jobs.filter((j) => j.status === 'failed').length;
  const left = jobs.some((j) => j.status === 'failed' || j.status === 'stopped');
  // A file that didn't save says why without being asked.
  useEffect(() => { if (failed) setOpen(true); }, [failed]);
  const odd = arrived?.filter((a) => a.as !== 'added' && a.as !== 'found') ?? [];
  const fine = Boolean(arrived?.length) && !odd.length;
  // Good news goes by itself. Anything to act on stays until it is closed.
  useEffect(() => {
    if (!fine) return;
    const timer = window.setTimeout(() => setArrived(null), 8000);
    return () => window.clearTimeout(timer);
  }, [fine, setArrived]);
  // It also makes room for anything newer that is said beside it.
  useEffect(() => { if (fine && wall.did) setArrived(null); }, [wall.did]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <>
      {arriving ? (
        <section className="tray" aria-label="Bringing clips in">
          <div className="tr-head"><p role="status"><b>Bringing in {arriving.n} of {arriving.of}</b></p><button type="button" className="su-tb" onClick={wall.stopBringing}>Stop</button></div>
          <i className="tr-bar"><i style={{ scale: `${(arriving.n - 1) / arriving.of} 1` }} /></i>
          <small className="tr-now">{arriving.name}</small>
        </section>
      ) : arrived?.length ? (
        <section className="tray" aria-label="What came in">
          <div className="tr-head"><p role="status"><b>{arrivalWords(arrived)}</b></p><button type="button" className="su-ib" aria-label="Close this list" title="Close" onClick={() => setArrived(null)}><SuIcon name="x" size={16} /></button></div>
          {odd.length ? (
            <details open={odd.some((a) => a.why) || undefined}>
              <summary>See {odd.length === 1 ? 'which one' : `all ${odd.length}`}</summary>
              <ul>{odd.map((a, i) => <li key={i}><span><b>{a.name}</b><small>{a.why ?? { other: 'Not a video.', here: 'Here already, with your edit.', over: 'Past the limit for one go.', stopped: 'Left when you stopped.' }[a.as as 'other']}</small></span></li>)}</ul>
            </details>
          ) : null}
        </section>
      ) : null}
      {jobs.length && (busy || left || !up) ? (
        <section className="tray" aria-label="Saving">
          <div className="tr-head">
            <p role="status"><b>{jobWords(jobs)}</b></p>
            {busy ? <button type="button" className="su-tb" onClick={stopAll}>Stop</button> : left ? <button type="button" className="su-tb" onClick={() => void wall.resume()}>{jobs.some((j) => j.status === 'stopped') ? 'Carry on' : 'Try again'}</button> : null}
            <button type="button" className="su-ib tr-more" aria-expanded={open} aria-label="Each file" title="Each file" onClick={() => setOpen(!open)}><SuIcon name="chev" size={16} /></button>
            {busy ? null : <button type="button" className="su-ib" aria-label="Clear this list" title="Clear this list" onClick={clearList}><SuIcon name="x" size={16} /></button>}
          </div>
          {busy ? <i className="tr-bar"><i style={{ scale: `${(done + percent / 100) / jobs.length} 1` }} /></i> : null}
          {open ? (
            <ul>{jobs.map((j) => (
              <li key={j.id} data-st={j.status}>
                <span><b>{j.name}</b><small>{j.status === 'failed' ? j.error : j.status === 'done' && j.file ? j.file : j.status === 'running' ? `Saving, ${percent}%` : JOB[j.status]}</small></span>
                {j.status === 'waiting' || j.status === 'running' ? <button type="button" className="su-ib" aria-label={`Leave out ${j.name}`} title="Leave this one out" onClick={() => stopOne(j.id)}><SuIcon name="x" size={16} /></button>
                  : j.status === 'done' ? <SuIcon name="tick" size={17} /> : <button type="button" className="su-tb" onClick={() => void wall.resume(j.id)}>Try again</button>}
              </li>
            ))}</ul>
          ) : null}
          {canPickFolder() && (busy || left) ? (
            <p className="tr-to">{folder ? <>Into the folder “{folder}”.</> : <>Into your downloads.{busy && jobs.length > 1 && !inDesktop ? ' If the browser asks about several downloads, allow it.' : ''}</>} <button type="button" className="link" onClick={() => void pickFolder('readwrite').then((f) => { if (f) setFolder(f); })}>{folder ? 'Change it' : 'Choose a folder'}</button></p>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/** Stays at the foot of the page: what just happened, what is on its way, and the bar for the chosen clips. */
export function Dock({ wall, open, bar = true, shown = [], onFind, onOpen, onDelete, onLost }: { wall: Wall; open?: string; /** Off while clips are looked at one by one. */ bar?: boolean; shown?: readonly ClipRow[]; onFind: () => void; onOpen: (row: ClipRow) => void; onDelete: () => Promise<void>; /** The button that held the keyboard is gone. */ onLost?: () => void }) {
  const { did, chosen, copying, tell } = wall;
  const up = bar && Boolean(chosen.length || copying);
  const said = useRef<HTMLDivElement>(null);
  const lastUndo = Boolean(did?.undo) && !up && wall.canUndo();
  // News goes by itself, after long enough to read it. A problem stays, and so does the only Undo in sight.
  useEffect(() => {
    if (!did || did.bad || lastUndo) return;
    const timer = window.setTimeout(() => { if (!said.current?.matches(':hover, :focus-within')) tell(''); }, Math.max(7000, did.text.length * 110));
    return () => window.clearTimeout(timer);
  }, [did, lastUndo, tell]);
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    if (document.activeElement === document.body) onLost?.();
  }, [did, onLost]);
  return (
    <div className="dock" data-up={up || undefined}>
      <div className="d-side"><Tray wall={wall} up={up} /></div>
      <div className="d-said" ref={said} role="status" data-bad={did?.bad || undefined}>
        {did ? <p key={did.n}><span>{did.text}</span>{lastUndo ? <button type="button" onClick={() => { pressed.current = true; void wall.undo(); }}>Undo</button> : null}<button type="button" className="su-ib" aria-label="Dismiss" onClick={() => { pressed.current = true; tell(''); }}><SuIcon name="x" size={15} /></button></p> : null}
      </div>
      {up ? <Bar wall={wall} open={open} hidden={chosen.filter((r) => !shown.some((s) => s.key === r.key)).length} others={shown.filter((r) => r.key !== copying?.from).map((r) => r.key)} onFind={onFind} onOpen={onOpen} onDelete={onDelete} /> : null}
    </div>
  );
}
