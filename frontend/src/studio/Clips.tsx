import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { clearSavedEdits, editStore, keepEdits, listEdits, matchEditSource, type EditSummary } from '../features/quickEditor/editStore';
import { receiveClip } from '../beta/transfer';
import { HERE, inDesktop, TAB, WHO } from '../features/quickEditor/here';
import { totalOutputDuration } from '../features/quickEditor/model';
import { stageClock } from '../features/quickEditor/stageFrame';
import type { Editor } from '../pages/QuickEditor';
import { SuIcon, type IconName } from './icons';
import { Mirror } from './media';
import Front, { type Shot } from './Front';
import { Chips, Pair, Search, SourceView } from './parts';
import { clearShelf, fileFromHandle, readShelf, trimShelf, type ShelfRow, type ShelfState } from './shelf';

export type Example = { id: string; name: string; load: (signal: AbortSignal) => Promise<File>; still: string; film: string; focus: number; by: string; source: string };
export type ClipRow = EditSummary & { shelf: ShelfRow | null; wide: string | null; tall: string | null };

const drop = (rows: readonly ClipRow[]) => rows.forEach((r) => { if (r.wide) URL.revokeObjectURL(r.wide); if (r.tall) URL.revokeObjectURL(r.tall); });

/** The saved edits with their pictures. `null` means this browser won't show them. */
export function useClips(): { rows: ClipRow[] | null; /** They have been looked for. */ ready: boolean; refresh: () => void } {
  const [rows, setRows] = useState<ClipRow[] | null>([]);
  const [ready, setReady] = useState(false);
  const turn = useRef(0);
  const held = useRef<ClipRow[]>([]);
  const refresh = useCallback(() => {
    const mine = ++turn.current;
    void Promise.all([listEdits().catch(() => null), readShelf()]).then(([edits, shelf]) => {
      if (mine !== turn.current) return;
      setReady(true);
      if (!edits) { setRows(null); return; }
      const next = edits.map((e): ClipRow => {
        const row = shelf.get(e.key) ?? null;
        return { ...e, shelf: row, wide: row?.wide ? URL.createObjectURL(row.wide) : null, tall: row?.tall ? URL.createObjectURL(row.tall) : null };
      });
      const old = held.current;
      held.current = next;
      setRows(next);
      window.setTimeout(() => drop(old), 1000);
      void trimShelf(new Set(edits.map((e) => e.key)));
    });
  }, []);
  useEffect(() => {
    refresh();
    const cleared = () => { void clearShelf().then(refresh); };
    window.addEventListener('focus', refresh);
    window.addEventListener('tiltup:edits-cleared', cleared);
    return () => {
      turn.current += 1;
      drop(held.current);
      window.removeEventListener('focus', refresh);
      window.removeEventListener('tiltup:edits-cleared', cleared);
    };
  }, [refresh]);
  return { rows, ready, refresh };
}

type Filter = 'All' | ShelfState;
const FILTERS: ReadonlyArray<[Filter, IconName]> = [['All', 'grid'], ['Editing', 'cut'], ['Ready', 'check'], ['Exported', 'down']];
const ago = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
function when(at: number): string {
  const minutes = Math.round((at - Date.now()) / 60_000);
  if (minutes > -1) return 'Just now';
  if (minutes > -60) return ago.format(minutes, 'minute');
  if (minutes > -60 * 24) return ago.format(Math.round(minutes / 60), 'hour');
  return ago.format(Math.round(minutes / 60 / 24), 'day');
}
const KEPT = { 30: 'for 30 days after your last change', 365: 'for a year after your last change', always: 'until you delete them' } as const;
const bare = (name: string) => name.replace(/\.[^.]+$/, '');
/** The clip that is open now, in the row of clips. */
const OPEN = 'open';

export default function Clips({ ed, rows, ready, refresh, examples = [], wanted, onWanted, onOpen, onResume, onContinue, onSettings, setNote }: {
  ed: Editor; rows: ClipRow[] | null; ready: boolean; refresh: () => void; examples?: readonly Example[];
  /** A saved clip asked for from somewhere else, and what to call once it has been taken up. */
  wanted: string | null; onWanted: () => void;
  onOpen: () => void; onContinue: () => void; onSettings: () => void;
  /** Opens a file that is known to match a saved edit, and picks that edit up. */
  onResume: (file: File, handle?: FileSystemFileHandle) => void;
  setNote: (note: string) => void;
}) {
  /** The clip behind the page. */
  const [at, setAt] = useState<string | null>(null);
  const [filter, setFilter] = useState<Filter>('All');
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  /** The clip Momentsnip couldn't find again, so the next press asks for the file. */
  const [moved, setMoved] = useState('');
  const picking = useRef<ClipRow | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const task = useRef<AbortController | null>(null);
  useEffect(() => { refresh(); return () => task.current?.abort(); }, [refresh]);

  /** Asking puts the focus on the safe answer; answering puts it back where the person was. */
  const root = useRef<HTMLDivElement>(null);
  const focusSoon = (find: () => HTMLElement | null | undefined) => requestAnimationFrame(() => find()?.focus());
  const ask = (what: string) => { setAsking(what); focusSoon(() => root.current?.querySelector<HTMLElement>('.ask [data-keep]')); };
  const keep = (what: string) => { setAsking(null); focusSoon(() => root.current?.querySelector<HTMLElement>(`[data-bin="${CSS.escape(what)}"]`)); };

  const all = rows ?? [];
  const exampleOf = (row: ClipRow) => examples.find((e) => e.id === row.sourceId);
  const label = (r: ClipRow): ShelfState => r.shelf?.state ?? 'Editing';
  const shown = all.filter((r) => (filter === 'All' || label(r) === filter) && r.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const count = (f: Filter) => (f === 'All' ? all.length : all.filter((r) => label(r) === f).length);

  const start = () => {
    task.current?.abort();
    const mine = new AbortController();
    task.current = mine;
    setBusy(true);
    return mine;
  };
  async function openExample(example: Example) {
    const mine = start();
    setNote('Opening the example…');
    try {
      const file = await example.load(mine.signal);
      if (mine.signal.aborted) return;
      setNote('');
      onResume(file);
    } catch {
      if (!mine.signal.aborted) setNote('The example didn’t load. Try again or choose your own clip.');
    } finally {
      if (!mine.signal.aborted) setBusy(false);
    }
  }
  async function resume(row: ClipRow, original?: File) {
    const example = exampleOf(row);
    const mine = start();
    const { signal } = mine;
    setNote(example ? 'Opening the example…' : 'Checking the original…');
    try {
      const origin = inDesktop && moved !== row.key ? row.shelf?.origin : undefined;
      const file = original ?? (example ? await example.load(signal)
        : origin ? await receiveClip(() => {}, origin).catch(() => null) : await fileFromHandle(row.shelf?.handle));
      if (signal.aborted) return;
      if (!file && origin) {
        setMoved(row.key);
        setNote(`“${bare(row.name)}” isn’t where it was, or it has changed. Your edit is safe. Choose the video again to carry on.`);
        return;
      }
      if (!file) {
        setNote(row.shelf?.handle ? 'The original has moved. Choose it again to carry on.' : '');
        picking.current = row;
        input.current?.click();
        return;
      }
      if (!(await matchEditSource(file, row.key, signal, row.revision))) {
        if (!signal.aborted) setNote(example ? 'The example has changed. Your edits are still here.' : 'Choose the same video you started with. A renamed copy works. A different cut does not.');
        return;
      }
      const current = await editStore.load(row.key);
      if (signal.aborted) return;
      if (!current || current.revision !== row.revision) {
        setNote(`This project changed in another ${TAB} or expired. Check the list and try again.`);
        refresh();
        return;
      }
      setNote('');
      onResume(file, original ? undefined : row.shelf?.handle);
    } catch {
      if (!signal.aborted) setNote(example ? 'The example didn’t load. Try again.' : 'Couldn’t read this video. Choose the original again.');
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  async function remove(row: ClipRow) {
    setAsking(null);
    const at = shown.findIndex((r) => r.key === row.key);
    const next = shown[at + 1] ?? shown[at - 1];
    try {
      const ok = await editStore.remove({ key: row.key, revision: row.revision });
      setNote(ok ? `Deleted the saved edit for “${bare(row.name)}”.` : `Couldn’t delete this edit. Check for changes in another ${TAB}.`);
    } catch {
      setNote(inDesktop ? 'Couldn’t delete the edit. Try again.' : 'Couldn’t delete the edit. Check your storage settings and try again.');
    }
    if (all.length === 1) emptied.current = true;
    refresh();
    focusSoon(() => (next && root.current?.querySelector<HTMLElement>(`[data-bin="${CSS.escape(next.key)}"]`)?.closest('li')?.querySelector<HTMLElement>('.open')) || root.current?.querySelector<HTMLElement>('.pri'));
  }

  useEffect(() => {
    if (!wanted) return;
    const row = all.find((r) => r.key === wanted);
    onWanted();
    if (row) void resume(row);
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps

  const askAgain = (row: ClipRow) => !row.shelf?.handle && !(inDesktop && row.shelf?.origin && moved !== row.key) && !exampleOf(row);
  const chips = FILTERS.map(([id]) => ({ id, name: id, count: count(id) }));
  // Nothing to file yet, so the first clip gets the whole window.
  const first = !ed.sourceFile && !all.length;
  /** The last saved edit was just deleted, so the page turns into the first one and the focus goes to its button. */
  const emptied = useRef(false);
  useEffect(() => {
    if (!emptied.current || all.length) return;
    emptied.current = false;
    root.current?.querySelector<HTMLElement>('.front .pri')?.focus();
  }, [all.length]);
  if (first && !ready) return <div className="place clips first" />;
  const unread = rows === null ? <p role="status">{inDesktop ? 'Your saved edits can’t be read right now. Close Tiltup and open it again before making changes.' : 'Saved edits are unavailable. Check this browser’s storage settings before making changes.'}</p> : null;
  const stays = <p><b>Kept {HERE}.</b> Your clips aren’t uploaded. Edits stay {KEPT[keepEdits()]}.</p>;
  const shots: Shot[] = first
    ? examples.map((e) => ({ id: e.id, name: e.name, wide: e.still, film: e.film, focus: e.focus }))
    : [
      ...(ed.sourceFile ? [{ id: OPEN, name: bare(ed.sourceFile.name), wide: null, view: {
        wide: <SourceView ed={ed} label="The original" />,
        tall: <Mirror from={ed.previewCanvasRef as RefObject<HTMLCanvasElement>} state={ed.state} videoEl={ed.videoEl} playhead={ed.playhead} label="Your edit" />,
      } }] : []),
      ...all.filter((r) => !ed.sourceFile || r.key !== ed.saveSession?.key).map((r) => ({ id: r.key, name: bare(r.name), wide: r.wide, tall: r.tall })),
    ].slice(0, 5);
  if (!shots.length) shots.push({ id: '', name: '', wide: null });
  const front = shots.find((s) => s.id === at) ?? shots[0];
  const saved = all.find((r) => r.key === front.id);
  const credited = examples.filter((e) => (first ? e.id === front.id : all.some((r) => r.sourceId === e.id)));
  const credit = credited.length ? (
    <p className="credit">{credited.map((e) => `${e.name} by ${e.by}`).join('; ')}. <a className="link" href={inDesktop ? credited[0].source : './MEDIA-NOTICE.txt'} target="_blank" rel="noopener noreferrer">{inDesktop ? 'See the source' : 'Credits'}</a></p>
  ) : null;
  return (
    <div className={`place clips${first ? ' first' : ''}`} ref={root}>
      {first ? (
        <Front key="first" label="Start" title={<>Wide clip in.<br /> Tall post out.</>} shots={shots} at={front.id} onAt={(id) => { if (id) setAt(id); }} busy={busy}
          row={examples.length ? { title: 'Or start with one of these', verb: 'Try the example' } : undefined} foot={<>{stays}{credit}</>}
          onOpen={(id) => { const example = examples.find((e) => e.id === id); if (example) void openExample(example); }}>
          <p><span className="not-phone">Drop a video anywhere in this window. </span>Tiltup lays it out for a phone, cuts the quiet and helps you write the post.</p>
          {unread}
          <div className="row">
            <button type="button" className="pri" onClick={onOpen}><SuIcon name="plus" size={18} />Open a clip</button>
            {examples.length ? null : <button type="button" className="sec" disabled={ed.sampleLoading} onClick={() => void ed.loadSample()}>{ed.sampleLoading ? 'Opening…' : 'Try the example'}</button>}
          </div>
        </Front>
      ) : (
        <Front key="back" named label={front.id === OPEN ? 'Open now' : 'Latest edit'} title={front.name} shots={shots} at={front.id} onAt={setAt} busy={busy}
          row={{ title: shots.length > 1 ? 'Or open one of these' : undefined, verb: 'Open' }} foot={all.length ? undefined : stays}
          onOpen={(id) => { const row = all.find((r) => r.key === id); if (row) void resume(row); else onContinue(); }}>
          {saved ? (
            <>
              <p>{label(saved)}. Last changed {when(saved.savedAt).toLocaleLowerCase()}.{askAgain(saved) ? ` Your edit is saved. ${WHO} needs the video itself once more.` : ''}</p>
              <div className="row"><button type="button" className="pri" disabled={busy} onClick={() => void resume(saved)}>{askAgain(saved) ? 'Choose the video again' : 'Pick up where you left off'}</button></div>
            </>
          ) : (
            <>
              <p>{stageClock(totalOutputDuration(ed.state))} long, {ed.state.segments.length} {ed.state.segments.length === 1 ? 'part' : 'parts'}.</p>
              <div className="row"><button type="button" className="pri" onClick={onContinue}>Continue</button></div>
            </>
          )}
          {unread}
        </Front>
      )}

      {all.length ? (
        <div className="f-lib">
          <aside className="side" aria-label="Clips">
            {FILTERS.map(([id, icon]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}><SuIcon name={icon} size={17} />{id === 'All' ? 'All clips' : id}<em>{count(id) || ''}</em></button>
            ))}
            <div className="grow" />
            <div className="where">{stays}</div>
            <button type="button" onClick={onSettings}><SuIcon name="clock" size={17} />Change how long</button>
            {asking === 'all' ? (
              <div className="ask" role="group" aria-label="Delete every saved edit?"><p>Delete every saved edit? Your originals and exports stay. This can’t be undone.</p>
                <div className="row"><button type="button" className="sec sm" onClick={() => { setAsking(null); emptied.current = true; void clearSavedEdits().then(refresh); }}>Delete all</button><button type="button" className="su-tb" data-keep onClick={() => keep('all')}>Keep them</button></div>
              </div>
            ) : <button type="button" data-bin="all" onClick={() => ask('all')}><SuIcon name="trash" size={17} />Delete all saved edits</button>}
          </aside>
          <div className="body">
            <div className="lib">
              <h2>Your clips</h2>
              <Chips label="Show" all={chips} value={filter} onChange={setFilter} />
              <Search value={query} onChange={setQuery} label="Search clips" />
            </div>
            {shown.length ? (
              <ul className="cards">
                {shown.map((r) => (
                  <li key={r.key} className="card">
                    <button type="button" className="open" disabled={busy} title={r.name} onClick={() => void resume(r)}>
                      <Pair wide={r.wide} tall={r.tall} /><b>{bare(r.name)}</b>
                      <span className="meta"><span className="st" data-st={label(r)}>{label(r)}</span><span>{stageClock(r.duration)}</span><span>{when(r.savedAt)}</span></span>
                    </button>
                    {asking === r.key ? (
                      <div className="ask" role="group" aria-label={`Delete ${bare(r.name)}?`}><p>Delete this saved edit? Your original and exports stay. This can’t be undone.</p>
                        <div className="row"><button type="button" className="sec sm" onClick={() => void remove(r)}>Delete it</button><button type="button" className="su-tb" data-keep onClick={() => keep(r.key)}>Keep it</button></div>
                      </div>
                    ) : <button type="button" className="su-ib" aria-label={`Delete the saved edit for ${bare(r.name)}`} title="Delete saved edit" data-bin={r.key} onClick={() => ask(r.key)}><SuIcon name="trash" size={17} /></button>}
                  </li>
                ))}
              </ul>
            ) : (
              <div className="none"><b>No clips match</b><p>Try another name, or show every clip.</p><button type="button" className="sec" onClick={() => { setFilter('All'); setQuery(''); }}>Show every clip</button></div>
            )}
            {credit}
          </div>
        </div>
      ) : null}
      <input ref={input} hidden type="file" accept="video/*" aria-label="Choose the original video" onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        const row = picking.current;
        picking.current = null;
        if (file && row) void resume(row, file);
      }} />
    </div>
  );
}
