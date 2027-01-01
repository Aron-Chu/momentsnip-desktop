import { useCallback, useEffect, useLayoutEffect, useRef, useState, type Dispatch, type RefObject, type SetStateAction } from 'react';
import { editStore, keepEdits, matchEditSource } from '../features/quickEditor/editStore';
import { receiveClip } from '../beta/transfer';
import { HERE, inDesktop, TAB, WHO } from '../features/quickEditor/here';
import { totalOutputDuration } from '../features/quickEditor/model';
import { stageClock } from '../features/quickEditor/stageFrame';
import type { Editor } from '../pages/QuickEditor';
import { asOpened, canPickFolder, filesIn, heldFile, pickFolder } from './arrive';
import { MOST } from './batch';
import { useProtection } from './protection';
import { SuIcon, type IconName } from './icons';
import { Mirror } from './media';
import { SHORTCUTS } from './shortcuts';
import Front, { Credit, exampleShot, type Shot } from './Front';
import { Chips, Search, SourceView } from './parts';
import Review from './Review';
import { bare, type ClipRow, type Example } from './rows';
import { canKeepHandles, fileFromHandle, pickVideos } from './shelf';
import { STATUS, Tile, when } from './Tile';
import type { Filter, Wall } from './useWall';
import { Dock, Strip } from './Wall';

const FILTERS: ReadonlyArray<[Filter, string, IconName]> = [['all', 'All', 'grid'], ['look', ...STATUS.look], ['ready', ...STATUS.ready], ['saved', ...STATUS.saved], ['missing', ...STATUS.missing]];
const KEPT = { 30: 'for 30 days after your last change', 365: 'for a year after your last change', always: 'until you delete them' } as const;
/** The clip that is open now, in the row of clips. */
const OPEN = 'open';

export default function Clips({ ed, wall, readable, ready, refresh, examples = [], named, wanted, onWanted, onOpen, onResume, onContinue, onThings, setNote }: {
  ed: Editor; wall: Wall; /** This browser shows its saved edits. */ readable: boolean; ready: boolean; refresh: () => void; examples?: readonly Example[];
  /** The look a link asked for, while there is no clip open to show it on. */
  named: { name: string; description: string } | null;
  /** A saved clip asked for from somewhere else, and what to call once it has been taken up. */
  wanted: string | null; onWanted: () => void;
  onOpen: () => void; onContinue: () => void; onThings: () => void;
  /** Opens a file that is known to match a saved edit, and picks that edit up. */
  onResume: (file: File, handle?: FileSystemFileHandle) => void;
  setNote: Dispatch<SetStateAction<string>>;
}) {
  const [protection] = useProtection();
  const atRisk = !inDesktop && protection !== 'checking' && protection !== 'protected';
  /** The clip behind the page. */
  const [at, setAt] = useState<string | null>(null);
  const { rows: all, filter, setFilter, query, setQuery, picked, copying, pick, play } = wall;
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  /** The clip Momentsnip couldn't find again, so the next press asks for the file. */
  const [moved, setMoved] = useState('');
  const picking = useRef<ClipRow | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const several = useRef<HTMLInputElement>(null);
  const folder = useRef<HTMLInputElement | null>(null);
  const task = useRef<AbortController | null>(null);
  useEffect(() => { refresh(); return () => task.current?.abort(); }, [refresh]);

  /** Asking puts the focus on the safe answer; answering puts it back where the person was. */
  const root = useRef<HTMLDivElement>(null);
  const focusSoon = (find: () => HTMLElement | null | undefined) => requestAnimationFrame(() => find()?.focus());
  const ask = (what: string) => { setAsking(what); focusSoon(() => root.current?.querySelector<HTMLElement>('.ask [data-keep]')); };
  const keep = (what: string) => { setAsking(null); focusSoon(() => root.current?.querySelector<HTMLElement>(`[data-bin="${CSS.escape(what)}"]`)); };

  const exampleOf = (row: ClipRow) => examples.find((e) => e.id === row.sourceId);
  const label = (r: ClipRow) => STATUS[r.status][0];
  // A clip whose video was saved can still have lost the clip it came from, so that is asked of each one.
  const inside = (r: ClipRow, f: Filter) => f === 'all' || (f === 'missing' ? !r.found : r.status === f);
  const shown = all.filter((r) => inside(r, filter) && r.name.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase()));
  const count = (f: Filter) => all.filter((r) => inside(r, f)).length;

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
      const file = original ?? (await asOpened(heldFile(row.key))) ?? (example ? await example.load(signal)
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
  async function removeAll() {
    setNote('');
    setBusy(true);
    const cleared = await ed.deleteAllEdits().catch(() => false);
    setBusy(false);
    if (!cleared) {
      setNote(`Couldn’t delete your edits. They’re all still here. ${inDesktop ? 'Try again.' : 'Close other Tiltup tabs and try again.'}`);
      return;
    }
    setAsking(null);
    // A storage warning from deleting the post text takes priority over the confirmation.
    setNote((message) => message || 'Deleted every edit and its post text.');
    emptied.current = true;
    refresh();
  }
  async function remove(row: ClipRow) {
    setNote('');
    setAsking(null);
    const at = shown.findIndex((r) => r.key === row.key);
    const next = shown[at + 1] ?? shown[at - 1];
    try {
      const ok = await ed.deleteEdit(row);
      // A storage warning from deleting the post text takes priority over the confirmation.
      if (ok) setNote((message) => message || `Deleted the edit for “${bare(row.name)}”.`);
      else setNote(`Couldn’t delete this edit. Check for changes in another ${TAB}.`);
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
    const example = examples.find((e) => e.id === wanted);
    onWanted();
    if (row) void resume(row);
    else if (example) void openExample(example);
  }, [wanted]); // eslint-disable-line react-hooks/exhaustive-deps

  async function removeChosen() {
    const { chosen } = wall;
    let gone = 0;
    for (const row of chosen) if (await ed.deleteEdit(row).catch(() => false)) gone += 1;
    if (gone === all.length) emptied.current = true;
    wall.chooseNone();
    refresh();
    const left = chosen.length - gone;
    wall.tell(`Deleted ${gone} ${gone === 1 ? 'edit' : 'edits'}.${left ? ` ${left} changed in another ${TAB}, so ${left === 1 ? 'it was' : 'they were'} kept.` : ''}`, false, left > 0);
    if (gone < all.length) focusSoon(() => root.current?.querySelector<HTMLElement>('.cards .open, .lib button'));
  }

  /* ---------- The wall ---------- */

  const shownKeys = useRef<string[]>([]);
  shownKeys.current = shown.map((r) => r.key);
  const onPick = useCallback((key: string, on: boolean, shift: boolean) => pick(key, on, shift ? shownKeys.current : null), [pick]);
  const find = () => {
    if (canKeepHandles()) void pickVideos().then((got) => { if (got?.length) void wall.find(got); });
    else several.current?.click();
  };
  const addFolder = () => {
    if (canPickFolder()) void pickFolder('read').then(async (f) => { if (f) wall.bring(await filesIn(f)); }).catch(() => setNote('That folder couldn’t be read. Try dropping it here.'));
    else folder.current?.click();
  };
  const folders = canPickFolder() || 'webkitdirectory' in HTMLInputElement.prototype;
  const keys = useRef<(e: KeyboardEvent) => void>(() => {});
  keys.current = (e) => {
    const at = e.target as HTMLElement | null;
    if (e.defaultPrevented || e.isComposing || e.altKey || document.querySelector('dialog[open]') || at?.closest?.('input:not([type=checkbox]), textarea, select, [contenteditable]')) return;
    const mod = e.ctrlKey || e.metaKey;
    const k = e.key.toLowerCase();
    // The open clip has its own undo. Here it is the last thing done to these clips.
    if (mod && k === 'z' && !e.shiftKey && wall.canUndo()) { e.preventDefault(); void wall.undo(); return; }
    // Escape answers a question the safe way, then leaves the review.
    if (k === 'escape' && asking) { e.preventDefault(); keep(asking); return; }
    if (k === 'escape' && wall.review) { e.preventDefault(); wall.endReview(); return; }
    if (wall.review || !many) return;
    if (mod && k === 'a' && !e.shiftKey && shown.length) { e.preventDefault(); wall.choose(shown.map((r) => r.key).filter((key) => key !== copying?.from)); } else if (k === 'escape' && wall.bar === 'main' && picked.size) { e.preventDefault(); wall.chooseNone(); }
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => keys.current(e);
    window.addEventListener('keydown', key, true);
    return () => window.removeEventListener('keydown', key, true);
  }, []);

  const askAgain = (row: ClipRow) => !heldFile(row.key) && !row.shelf?.handle && !(inDesktop && row.shelf?.origin && moved !== row.key) && !exampleOf(row);
  const chips = FILTERS.map(([id, name]) => ({ id, name, count: count(id) })).filter((c) => c.count || c.id === 'all' || c.id === filter);
  // Nothing to file yet, so the first clip gets the whole window.
  const first = !ed.sourceFile && !all.length && !wall.bulk;
  /** With more than a couple of clips, the clips themselves come first. */
  const many = all.length >= 3 || wall.bulk;
  /** The last saved edit was just deleted, so the page turns into the first one and the focus goes to its button. */
  const emptied = useRef(false);
  useEffect(() => {
    if (!emptied.current || all.length) return;
    emptied.current = false;
    root.current?.querySelector<HTMLElement>('.front .pri')?.focus();
  }, [all.length]);
  // The first page and the bar both go away while a button in them may hold the keyboard.
  // It then goes to the clip that was chosen last, or to the top of the clips.
  const chose = picked.size > 0 || Boolean(copying);
  const reviewing = Boolean(wall.review);
  const { anchor, into } = wall;
  const regain = useCallback(() => {
    const held = document.activeElement;
    // The page as a whole is where it lands when there is nothing better.
    if ((held && !held.contains(root.current) && held.checkVisibility()) || document.querySelector('dialog[open]')) return;
    const last = anchor.current;
    const tick = last ? root.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(last)}"] .t-tick input`) : null;
    if (tick) tick.focus();
    else root.current?.querySelector<HTMLElement>('.wall-top')?.focus({ preventScroll: true });
  }, [anchor]);
  // While the saved clips are still loading there is only an empty page, so nothing in it held the keyboard.
  const welcomed = first && ready;
  const was = useRef({ welcomed, chose, reviewing });
  useEffect(() => {
    const left = (was.current.welcomed && !first) || (was.current.chose && !chose) || (was.current.reviewing && !reviewing);
    was.current = { welcomed, chose, reviewing };
    if (!left) return;
    const look = requestAnimationFrame(regain);
    return () => cancelAnimationFrame(look);
  }, [first, welcomed, chose, reviewing, regain]);
  // Coming back from a clip starts from that clip.
  useEffect(() => {
    const from = into.current;
    if (!from || !many || reviewing) return;
    const look = requestAnimationFrame(() => {
      into.current = null;
      const held = document.activeElement;
      if (!held || held.contains(root.current) || !held.checkVisibility()) root.current?.querySelector<HTMLElement>(`[data-key="${CSS.escape(from)}"] .open`)?.focus();
    });
    return () => cancelAnimationFrame(look);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  /** Into the editor, where this clip may be open already. */
  const goInto = (row: ClipRow) => {
    into.current = row.key;
    if (ed.sourceFile && row.key === ed.saveSession?.key) onContinue(); else void resume(row);
  };
  // Coming back from a clip or from the review finds the same place on the page.
  const place = wall.scroll;
  useLayoutEffect(() => { if (ready && many && !reviewing && root.current) root.current.scrollTop = place.current; }, [ready, many, reviewing, place]);
  // With the last clip gone the page starts again, from its top.
  useLayoutEffect(() => { if (first && root.current) root.current.scrollTop = 0; }, [first]);
  if (first && !ready) return <div className="place clips first" />;
  const unread = !readable ? <p role="status">{inDesktop ? 'Your edits can’t be read right now. Close Tiltup and open it again before making changes.' : 'Your edits are unavailable. Check this browser’s storage settings before making changes.'}</p> : null;
  const stays = <p><b>Kept {HERE}.</b> Your clips aren’t uploaded. Tiltup keeps edits {KEPT[keepEdits()]}.{inDesktop ? '' : ' Clearing site data removes them.'}</p>;
  const chosenHere = wall.chosen.length > 0;
  const shots: Shot[] = first
    ? examples.map(exampleShot)
    : [
      ...(ed.sourceFile ? [{ id: OPEN, name: bare(ed.sourceFile.name), wide: null, view: {
        wide: <SourceView ed={ed} label="The original" />,
        tall: <Mirror from={ed.previewCanvasRef as RefObject<HTMLCanvasElement>} state={ed.state} videoEl={ed.videoEl} playhead={ed.playhead} label="Your edit" />,
      } }] : []),
      ...[...all].sort((a, b) => b.savedAt - a.savedAt).filter((r) => !ed.sourceFile || r.key !== ed.saveSession?.key).map((r) => ({ id: r.key, name: bare(r.name), wide: r.wide, tall: r.tall })),
    ].slice(0, 5);
  if (!shots.length) shots.push({ id: '', name: '', wide: null });
  const front = shots.find((s) => s.id === at) ?? shots[0];
  const saved = all.find((r) => r.key === front.id);
  const openKey = ed.sourceFile ? ed.saveSession?.key : undefined;
  /** With only a clip or two, there is room to offer the ones that come with Tiltup. */
  const offered = !many && all.length && filter === 'all' && !query ? examples.filter((e) => !all.some((r) => r.sourceId === e.id)) : [];
  const credited = examples.filter((e) => (first ? e.id === front.id : offered.includes(e) || all.some((r) => r.sourceId === e.id)));
  const credit = <Credit of={credited} />;
  const inputs = (
    <>
      <input ref={input} hidden type="file" accept="video/*" aria-label="Choose the original video" onChange={(e) => {
        const file = e.currentTarget.files?.[0];
        e.currentTarget.value = '';
        const row = picking.current;
        picking.current = null;
        if (file && row) void resume(row, file);
      }} />
      <input ref={several} hidden multiple type="file" accept="video/*" aria-label="Find the videos" onChange={(e) => {
        const files = [...(e.currentTarget.files ?? [])];
        e.currentTarget.value = '';
        if (files.length) void wall.find(files.map((file) => ({ file })));
      }} />
      <input ref={(el) => { folder.current = el; el?.setAttribute('webkitdirectory', ''); }} hidden multiple type="file" aria-label="Add a folder" onChange={(e) => {
        const files = [...(e.currentTarget.files ?? [])];
        e.currentTarget.value = '';
        if (files.length) wall.bring(files.map((file) => ({ file })));
      }} />
    </>
  );
  if (wall.review) return (
    <div className="place clips wall" ref={root}>
      <Review wall={wall} onOpen={goInto} onFind={find} />
      <Dock wall={wall} bar={false} onFind={find} onOpen={goInto} onDelete={removeChosen} />
      {inputs}
    </div>
  );
  const seeLook = named ? (
    <>
      <p>{named.description} Open a clip to see it there first. Nothing changes until you use it.</p>
      <div className="row"><button type="button" className="pri" onClick={onOpen}><SuIcon name="plus" size={18} />Open a clip</button></div>
    </>
  ) : null;
  return (
    <div className={`place clips${first ? ' first' : ''}${many ? ' wall' : ''}`} ref={root} onScroll={(e) => { if (many) place.current = e.currentTarget.scrollTop; }}>
      {named && !first ? (
        <Front key="look" label="Start" title={`See ${named.name} on your own clip`} shots={shots} at={front.id} onAt={setAt} busy={busy} row={{ title: 'Or open one of these', verb: 'Open' }}
          onOpen={(id) => { const row = all.find((r) => r.key === id); if (row) void resume(row); }}>
          {seeLook}
          {unread}
        </Front>
      ) : many ? null : first ? (
        <Front key="first" label="Start" title={named ? `See ${named.name} on your own clip` : <><span className="by-mouse">Drop a video<br /> anywhere</span><span className="by-touch">Wide clip in.<br /> Tall post out.</span></>} shots={shots} at={front.id} onAt={(id) => { if (id) setAt(id); }} busy={busy}
          row={examples.length ? { title: 'Or start with one of these', verb: 'Try the example' } : undefined} foot={<>{stays}{credit}</>}
          onOpen={(id) => { const example = examples.find((e) => e.id === id); if (example) void openExample(example); }}>
          {named ? seeLook : <p><span className="by-mouse">Or press {SHORTCUTS.paste}. </span>Tiltup lays it out for a phone, cuts the quiet and helps you write the post.</p>}
          {unread}
          {named ? null : <div className="row">
            <button type="button" className="pri" onClick={onOpen}><SuIcon name="plus" size={18} />Open a clip</button>
            {!folders ? null : <button type="button" className="sec not-phone" onClick={addFolder}><SuIcon name="folder" size={17} />Add a folder</button>}
            {examples.length ? null : <button type="button" className="sec" disabled={ed.sampleLoading} onClick={() => void ed.loadSample()}>{ed.sampleLoading ? 'Opening…' : 'Try the example'}</button>}
          </div>}
        </Front>
      ) : (
        <Front key="back" named label={front.id === OPEN ? 'Open now' : 'Latest edit'} title={front.name} shots={shots} at={front.id} onAt={setAt} busy={busy}
          row={shots.length > 1 ? { title: 'Or open one of these', verb: 'Open' } : undefined} foot={all.length ? undefined : stays}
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

      {all.length || many ? (
        <div className="f-lib">
          <aside className="side" aria-label="Clips">
            {FILTERS.map(([id, name, icon]) => (
              <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}><SuIcon name={icon} size={17} />{id === 'all' ? 'All clips' : name}<em>{count(id) || ''}</em></button>
            ))}
            <div className="grow" />
            <div className="where">{stays}{atRisk ? <p>This browser may also delete them when space runs low.{protection === 'unsupported' ? '' : ' You can protect them in Where your things are.'}</p> : null}</div>
            <button type="button" onClick={onThings}><SuIcon name="folder" size={17} />Where your things are</button>
            {asking === 'all' ? (
              <div className="ask" role="group" aria-label="Delete every edit?"><p>Delete every edit and its post text? {all.some((r) => r.key === openKey) ? 'The open clip closes too. ' : ''}Your originals and saved videos stay. This can’t be undone.</p>
                <div className="row"><button type="button" className="sec sm" disabled={busy} onClick={() => void removeAll()}>Delete all</button><button type="button" className="su-tb" disabled={busy} data-keep onClick={() => keep('all')}>Keep them</button></div>
              </div>
            ) : <button type="button" data-bin="all" onClick={() => ask('all')}><SuIcon name="trash" size={17} />Delete all edits</button>}
          </aside>
          <div className="body">
            {many && !named ? (
              <div className="w-drop not-phone">
                <p><b><span className="by-mouse">Drop a video anywhere</span><span className="by-touch">Add more clips</span></b><span className="by-mouse">Or press {SHORTCUTS.paste}. </span>Your clips stay on this device.</p>
                {folders ? <button type="button" className="sec" onClick={addFolder}><SuIcon name="folder" size={17} />Add a folder</button> : null}
              </div>
            ) : null}
            <div className="lib">
              {many && !named ? <h1 className="wall-top" tabIndex={-1}>Your clips</h1> : <h2 className="wall-top" tabIndex={-1}>Your clips</h2>}
              <Chips label="Show" all={chips} value={filter} onChange={setFilter} />
              {all.length > 6 || query ? <Search value={query} onChange={setQuery} label="Search clips" /> : null}
            </div>
            {many ? unread : null}
            {many && ed.sourceFile ? <p className="w-open"><span>Open now: <b>{bare(ed.sourceFile.name)}</b></span><button type="button" className="sec sm" onClick={onContinue}>Continue</button></p> : null}
            {many && all.length ? <Strip wall={wall} onFind={find} /> : null}
            {many && shown.length ? (
              <p className="w-tip">{chosenHere ? <button type="button" className="skip" onClick={() => root.current?.querySelector<HTMLElement>('.b-bar .pri')?.focus()}>Go to the buttons for the clips you chose</button> : null}<span className="not-phone">Up to {MOST} videos at a time. Shift and a click chooses everything in between.</span>
                <button type="button" className="su-tb" onClick={() => (shown.every((r) => picked.has(r.key) || r.key === copying?.from) ? wall.chooseNone() : wall.choose(shown.map((r) => r.key).filter((k) => k !== copying?.from)))}><SuIcon name="tick" size={16} />{shown.every((r) => picked.has(r.key) || r.key === copying?.from) ? 'Choose none' : shown.length === all.length ? 'Choose all' : `Choose these ${shown.length}`}</button></p>
            ) : null}
            {shown.length ? (
              <ul className="cards" data-copying={copying ? '' : undefined}>
                {shown.map((r) => (
                  <Tile key={r.key} row={r} on={picked.has(r.key)} from={copying?.from === r.key} job={wall.onWay(r)} playing={wall.playing?.key === r.key ? wall.playing : null} disabled={busy}
                    onPick={onPick} onPlay={(row) => (row.found ? void play(row) : find())} onEnd={wall.stopPlaying} onOpen={goInto} onBin={ask}>
                    {asking === r.key ? (
                      <div className="ask" role="group" aria-label={`Delete ${bare(r.name)}?`}><p>Delete this edit and its post text? {r.key === openKey ? 'It’s open now, so it closes too. ' : ''}Your original and saved videos stay. This can’t be undone.</p>
                        <div className="row"><button type="button" className="sec sm" onClick={() => void remove(r)}>Delete it</button><button type="button" className="su-tb" data-keep onClick={() => keep(r.key)}>Keep it</button></div>
                      </div>
                    ) : null}
                  </Tile>
                ))}
                {!many && filter === 'all' && !query ? <li className="card"><button type="button" className="t-more" onClick={onOpen}><span className="t-pic"><SuIcon name="plus" size={26} /></span><b>New clip</b><small>Choose a video<span className="by-mouse">, or drop it here</span></small></button></li> : null}
              </ul>
            ) : all.length ? (
              <div className="none"><b>No clips match</b><p>Try another name, or show every clip.</p><button type="button" className="sec" onClick={() => { setFilter('all'); setQuery(''); }}>Show every clip</button></div>
            ) : wall.arriving ? null : (
              <div className="none"><b>No clips here yet</b><p>Drop videos or a whole folder anywhere in this window, up to {MOST} at a time.</p></div>
            )}
            {offered.length ? (
              <section className="tries" aria-labelledby="tries">
                <h3 id="tries">Examples to try</h3>
                <ul>{offered.map((e) => (
                  <li key={e.id} className="card"><button type="button" className="t-more" disabled={busy} aria-label={`Try the example ${e.name}`} onClick={() => void openExample(e)}><span className="t-pic">{e.still ? <img src={e.still} alt="" loading="lazy" decoding="async" /> : null}</span><b>{e.name}</b></button></li>
                ))}</ul>
              </section>
            ) : null}
            {credit}
            {/* A page about one look has one thing to do. */}
            {named ? null : <Dock wall={wall} open={openKey} shown={shown} onFind={find} onOpen={goInto} onDelete={removeChosen} onLost={regain} />}
          </div>
        </div>
      ) : null}
      {inputs}
    </div>
  );
}
