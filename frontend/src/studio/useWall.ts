import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { changeEdits, editSource, editStore, restoreSavedEdit, toSavedEdit, undoEdits } from '../features/quickEditor/editStore';
import { inDesktop } from '../features/quickEditor/here';
import type { QuickEditorState } from '../features/quickEditor/model';
import { receiveClip } from '../beta/transfer';
import type { Editor } from '../pages/QuickEditor';
import { bringIn, findVideos, hold, redraw, videoOf } from './arrive';
import { arrivalWords, changed, clips, going, needsOf, nothing, outcomeWords, tally, type Arrival, type Change as BatchChange, type Edit, type Outcome, type Travels } from './batch';
import type { CheckRow } from './checks';
import type { Change } from './parts';
import { quickFix } from './ready';
import { asOpen, bare, type ClipRow, type Example } from './rows';
import { carryOn, onMade, readyFiles, readyFolder, reopenSaving, saveClips, setLive, tryAgain, useSaving, type Live } from './saveQueue';
import { putOnShelf, readShelf, type Picked } from './shelf';

export type Filter = 'all' | ClipRow['status'];
/** What the bar at the bottom is showing. */
export type BarMode = 'main' | 'shape' | 'color' | 'look' | 'bin';
export type Fixing = { key: string; fix: NonNullable<CheckRow['fix']> };
type Undone = { back: number; left: number };
type Step = { text: string; undo: () => Promise<Undone> };
type Verdict = Edit | 'same' | 'approved' | 'long' | 'unheard';

/**
 * Many clips at once: which are chosen, one change for all of them and its undo, what is coming in, and
 * the review. It lives above the pages, so going into a clip and back finds everything as it was.
 */
export function useWall({ ed, rows: stored, refresh, change, examples, onWall }: {
  ed: Editor; rows: ClipRow[] | null; refresh: () => Promise<void>; change: Change; examples: readonly Example[];
  /** Goes to the page with the wall on it. */ onWall: () => void;
}) {
  const openKey = ed.sourceFile && !ed.restoreOffer ? ed.saveSession?.key : undefined;
  const { sourceFile, saveSession } = ed;
  useEffect(() => { if (sourceFile && saveSession) hold(saveSession.key, sourceFile); }, [sourceFile, saveSession]);
  const rows = useMemo(() => (stored ?? [])
    .map((r) => (r.key === openKey ? asOpen(r, { state: ed.state, wall: ed.wall }) : r))
    .sort((a, b) => b.added - a.added), [stored, openKey, ed.state, ed.wall]);

  const now = useRef({ ed, change, rows, openKey, examples });
  now.current = { ed, change, rows, openKey, examples };

  /* ---------- Choosing ---------- */

  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [bar, setBar] = useState<BarMode>('main');
  const [copying, setCopying] = useState<{ from: string; travels: Travels } | null>(null);
  const [filter, setFilter] = useState<Filter>('all');
  const [query, setQuery] = useState('');
  const anchor = useRef<string | null>(null);
  const scroll = useRef(0);
  /** The clip that was gone into, so coming back starts from it. */
  const into = useRef<string | null>(null);
  const chosen = useMemo(() => rows.filter((r) => picked.has(r.key) && r.key !== copying?.from), [rows, picked, copying]);
  const pick = useCallback((key: string, on: boolean, range: readonly string[] | null) => {
    const from = range && anchor.current ? range.indexOf(anchor.current) : -1;
    const to = range ? range.indexOf(key) : -1;
    const keys = from >= 0 && to >= 0 ? range!.slice(Math.min(from, to), Math.max(from, to) + 1) : [key];
    anchor.current = key;
    setPicked((was) => { const next = new Set(was); for (const k of keys) if (on) next.add(k); else next.delete(k); return next; });
  }, []);
  const choose = useCallback((keys: readonly string[]) => setPicked(new Set(keys)), []);
  const chooseNone = useCallback(() => { setPicked(new Set()); setBar('main'); setCopying(null); }, []);
  // A question about some clips is over once others are chosen, and no row of tools outlives its clips.
  useLayoutEffect(() => { setBar((b) => (b === 'bin' ? 'main' : b)); }, [picked]);
  const none = !chosen.length && !copying;
  useLayoutEffect(() => { if (none) setBar('main'); }, [none]);

  /* ---------- One change, many clips ---------- */

  const [did, setDid] = useState<{ n: number; text: string; undo: boolean; bad?: boolean } | null>(null);
  const said = useRef(0);
  const tell = useCallback((text: string, undo = false, bad = false) => setDid(text ? { n: (said.current += 1), text, undo, bad } : null), []);
  const steps = useRef<Step[]>([]);
  const line = useRef<Promise<unknown>>(Promise.resolve());
  /** One after another. An Undo pressed while a change is still being stored waits for it, then takes it back whole. */
  const inLine = useCallback(<T,>(work: () => Promise<T>): Promise<T> => {
    const next = line.current.then(work, work);
    line.current = next.catch(() => {});
    return next;
  }, []);

  /** Pictures catch up after the change is already kept. Each is drawn from the edit as it is by then, so a quick Undo never leaves an old one. */
  const drawing = useRef<Promise<unknown>>(Promise.resolve());
  const redrawAll = useCallback((keys: readonly string[]) => {
    drawing.current = drawing.current.then(async () => {
      const shelf = await readShelf();
      for (const key of keys) {
        const wide = shelf.get(key)?.wide;
        const saved = wide && (await editStore.load(key).catch(() => null));
        const edit = saved && restoreSavedEdit(saved, editSource(key)?.duration ?? 0);
        const tall = edit && (await redraw(wide, edit.state).catch(() => null));
        if (tall) await putOnShelf(key, { tall });
      }
      await refresh();
    }).catch(() => {});
  }, [refresh]);

  const apply = useCallback((text: string, keys: readonly string[], make: (edit: Edit, row: ClipRow) => Verdict, kind?: BatchChange['kind']): Promise<Outcome | null> => inLine(async () => {
    const { rows: all, openKey: open } = now.current;
    const by = new Map(all.map((r) => [r.key, r]));
    const o = nothing();
    const seen = new Set<string>();
    const next = (edit: Edit, key: string): Edit | null => {
      const row = by.get(key);
      if (!row) return null;
      seen.add(key);
      const result = make(edit, row);
      if (typeof result === 'string') { o[result] += 1; return null; }
      o.did += 1;
      const camera = (e: Edit) => needsOf(e, row.size, row.facts).some((r) => r.id === 'boxes');
      if (camera(result) && !camera(edit)) o.camera += 1;
      return result;
    };
    const mine = keys.filter((k) => by.has(k));
    const stored = await changeEdits(mine.filter((k) => k !== open), (saved) => {
      const edit = restoreSavedEdit(saved, editSource(saved.key)?.duration ?? 0);
      const to = edit && next(edit, saved.key);
      return to ? { ...toSavedEdit(saved.key, to.state, to.wall, Date.now(), saved.recipe), hadMusic: saved.hadMusic } : null;
    });
    if (!stored) {
      tell(`Nothing was changed. ${inDesktop ? 'Your edits can’t be stored right now. Try again.' : 'This browser has no room for it. Delete some edits and try again.'}`, false, true);
      return null;
    }
    let here: { before: Edit; after: QuickEditorState } | null = null;
    if (open && mine.includes(open)) {
      const { ed: editor, change: put } = now.current;
      const before = { state: editor.stateRef.current, wall: editor.wallRef.current };
      const to = next(before, open);
      if (to) {
        put(text, to.state);
        editor.setWall(to.wall);
        here = { before, after: to.state };
      }
    }
    o.gone = keys.length - seen.size;
    if (o.did) {
      steps.current.push({ text, undo: async () => {
        const back = stored.length ? await undoEdits(stored) : [];
        if (!back) return { back: 0, left: o.did };
        let n = back.length;
        const { ed: editor } = now.current;
        if (here && editor.stateRef.current === here.after) {
          editor.undo();
          editor.setWall(here.before.wall);
          n += 1;
        }
        redrawAll(back);
        return { back: n, left: o.did - n };
      } });
      redrawAll(stored.map((s) => s.key));
    }
    await refresh();
    tell(outcomeWords(text, o, kind), o.did > 0);
    return o;
  }), [inLine, refresh, redrawAll, tell]);

  const undo = useCallback(() => inLine(async () => {
    const step = steps.current.pop();
    if (!step) return;
    const { back, left } = await step.undo();
    await refresh();
    tell(`${back ? `Undone: ${step.text.charAt(0).toLowerCase()}${step.text.slice(1)}.` : 'Nothing was undone.'}${left ? ` ${clips(left)} changed since, so ${left === 1 ? 'it stays as it is' : 'they stay as they are'}.` : ''}`, steps.current.length > 0);
  }), [inLine, refresh, tell]);
  const canUndo = useCallback(() => steps.current.length > 0, []);

  const batch = useCallback((text: string, to: BatchChange) => apply(text, chosen.map((r) => r.key), (edit, row) => changed(edit, to, row.facts, row.okd !== undefined && row.okd === row.print), to.kind), [apply, chosen]);
  const editOf = useCallback(async (key: string): Promise<Edit | null> => {
    const { ed: editor, openKey: open } = now.current;
    if (key === open) return { state: editor.stateRef.current, wall: editor.wallRef.current };
    const saved = await editStore.load(key).catch(() => null);
    return saved && restoreSavedEdit(saved, editSource(key)?.duration ?? 0);
  }, []);
  const pasteLook = async () => {
    if (!copying) return;
    const from = await editOf(copying.from);
    if (!from) { tell('The clip you were copying from is gone. Choose another one.', false, true); return; }
    await batch('Same look', { kind: 'look', from, travels: copying.travels });
    setBar('main');
    setCopying(null);
  };

  const fix = useCallback(async (row: ClipRow, id: NonNullable<CheckRow['fix']>['id']) => {
    const hush = row.facts?.silences ?? [];
    const edit = await editOf(row.key);
    const first = edit && quickFix(id, edit.state, hush);
    if (!first) { tell('This one can’t be put right from here. Open the clip in the editor.', false, true); return null; }
    return apply(first.text, [row.key], (e) => {
      const to = quickFix(id, e.state, hush);
      return to ? { state: to.state, wall: e.wall } : 'same';
    });
  }, [apply, editOf, tell]);
  /** This version is fine as it is. Any change after this is looked at again. */
  const fine = useCallback((row: ClipRow) => inLine(async () => {
    const was = row.okd;
    await putOnShelf(row.key, { okd: row.print });
    steps.current.push({ text: 'Marked as fine', undo: async () => { await putOnShelf(row.key, { okd: was }); return { back: 1, left: 0 }; } });
    await refresh();
    tell(`“${bare(row.name)}” is marked as fine.`, true);
  }), [inLine, refresh, tell]);

  /* ---------- Bringing clips in ---------- */

  const [arriving, setArriving] = useState<{ n: number; of: number; name: string } | null>(null);
  const [arrived, setArrived] = useState<Arrival[] | null>(null);
  /** Someone who brings in several gets the wall first from then on. */
  const [bulk, setBulk] = useState(false);
  const coming = useRef<Promise<unknown>>(Promise.resolve());
  const halt = useRef<AbortController | null>(null);
  const bring = useCallback((all: readonly Picked[]) => {
    setBulk(true);
    onWall();
    if (!all.length) { setArrived(null); tell('There are no files in there.'); return; }
    coming.current = coming.current.then(async () => {
      const mine = halt.current = new AbortController();
      setArrived(null);
      tell('');
      setArriving({ n: 1, of: all.length, name: all[0].file.name });
      const done = await bringIn(all, mine.signal, (n, name) => { setArriving({ n, of: all.length, name }); if (n > 1) void refresh(); });
      halt.current = null;
      setArriving(null);
      await refresh();
      setArrived(done);
      const fresh = done.filter((a) => a.as === 'added' && a.key).map((a) => a.key!);
      // Chosen as they come in, so the first thing done is done to all of them.
      if (fresh.length > 1) setPicked(new Set(fresh));
    }).catch(() => { setArriving(null); tell('Something went wrong while bringing your clips in. The ones you see here are kept. Try the rest again.', false, true); });
  }, [onWall, refresh, tell]);
  const stopBringing = useCallback(() => halt.current?.abort(), []);
  const find = useCallback(async (all: readonly Picked[]) => {
    const missing = now.current.rows.filter((r) => !r.found).map((r) => r.key);
    const { found, strangers } = await findVideos(all, missing, new AbortController().signal);
    await refresh();
    tell([found.length ? arrivalWords(found.map(() => ({ name: '', as: 'found' }))) : 'None of those are the videos you started with. A renamed copy works. A different cut does not.',
      found.length && strangers.length ? `${strangers.length} didn’t match a missing one.` : ''].filter(Boolean).join(' '));
  }, [refresh, tell]);

  /* ---------- Playing one where it is ---------- */

  const [playing, setPlaying] = useState<{ key: string; file: File; state: QuickEditorState } | null>(null);
  const wants = useRef('');
  const exampleFile = useCallback(async (key: string): Promise<File | null> => {
    const id = editSource(key)?.id;
    const one = now.current.examples.find((e) => e.id === id);
    return one ? one.load(new AbortController().signal) : null;
  }, []);
  const play = useCallback(async (row: ClipRow) => {
    if (playing?.key === row.key) { wants.current = ''; setPlaying(null); return; }
    wants.current = row.key;
    const file = (await videoOf(row.key, row.shelf?.handle, true)) ?? (await exampleFile(row.key).catch(() => null))
      ?? (inDesktop && row.shelf?.origin ? await receiveClip(() => {}, row.shelf.origin).catch(() => null) : null);
    const edit = await editOf(row.key);
    if (wants.current !== row.key) return;
    if (!file || !edit) { setPlaying(null); tell(`The video for “${bare(row.name)}” isn’t where it was. Your edit is safe. Find the video to play it.`, false, true); void refresh(); return; }
    setPlaying({ key: row.key, file, state: edit.state });
  }, [playing, editOf, exampleFile, refresh, tell]);
  // A change to the clip that is playing shows in it at once.
  const playingNow = playing && rows.find((r) => r.key === playing.key)?.print;
  useEffect(() => {
    const key = wants.current;
    if (!key || !playingNow) return;
    void editOf(key).then((edit) => { if (edit && wants.current === key) setPlaying((was) => (was?.key === key ? { ...was, state: edit.state } : was)); });
  }, [playingNow, editOf]);
  const stopPlaying = useCallback(() => { wants.current = ''; setPlaying(null); }, []);

  /* ---------- Saving ---------- */

  const saving = useSaving();
  const { jobs, folder } = saving;
  /** This version of the clip has its turn coming, or is being made now. */
  const onWay = useCallback((row: ClipRow) => {
    const job = jobs.find((j) => j.key === row.key && (j.status === 'waiting' || j.status === 'running'));
    return !job || (job.status === 'running' && job.print && job.print !== row.print) ? undefined : job.status as 'waiting' | 'running';
  }, [jobs]);
  // The list makes room for the bar when it is done, so what came of it is said beside the bar.
  const making = going(jobs);
  const was = useRef(making);
  useEffect(() => {
    const over = was.current && !making;
    was.current = making;
    if (over && !none && jobs.every((j) => j.status === 'done')) tell(`${clips(jobs.length)} saved ${folder ? `into the folder “${folder}”` : 'to your downloads'}.`);
  }, [making, none, jobs, folder, tell]);
  const live = useRef<() => Live>(() => null);
  live.current = () => {
    const { ed: editor, openKey: open } = now.current;
    return open && editor.sourceFile && editor.timelineReady() ? { key: open, file: editor.sourceFile, state: editor.stateRef.current, wall: editor.wallRef.current, music: editor.musicBuffer } : null;
  };
  useEffect(() => {
    setLive(() => live.current(), exampleFile);
    void reopenSaving();
    return onMade(() => void refresh());
  }, [exampleFile, refresh]);
  const report = useCallback((how: 'ok' | 'elsewhere') => { if (how === 'elsewhere') tell('Another Tiltup tab is saving clips. Let it finish, or stop it there.', false, true); }, [tell]);
  const allow = async (list: readonly ClipRow[]) => {
    if (!(await readyFolder())) tell('Tiltup can’t use that folder now, so these go to your downloads.', false, true);
    await readyFiles(list.map((r) => r.shelf?.handle));
  };
  const save = async (list: readonly ClipRow[], again = false) => {
    tell('');
    await allow(list);
    report(await saveClips(list.map((r) => ({ key: r.key, name: bare(r.name), print: r.print, ...(again ? { again } : {}) }))));
  };
  const resume = async (id?: string) => {
    const left = new Set(saving.jobs.filter((j) => (id ? j.id === id : j.status === 'failed' || j.status === 'stopped')).map((j) => j.key));
    await allow(rows.filter((r) => left.has(r.key)));
    report(await (id ? tryAgain(id) : carryOn()));
  };
  const busy = Boolean(arriving) || going(saving.jobs);
  useEffect(() => {
    if (!busy) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [busy]);

  /* ---------- Looking at the ones that need it ---------- */

  const [review, setReview] = useState<{ keys: string[]; at: number } | null>(null);
  const [fixing, setFixing] = useState<Fixing | null>(null);
  const startReview = useCallback((list: readonly ClipRow[]) => { stopPlaying(); setDid(null); setReview({ keys: list.map((r) => r.key), at: 0 }); }, [stopPlaying]);
  const step = useCallback((by: number) => { stopPlaying(); setDid(null); setReview((r) => r && { ...r, at: Math.min(r.keys.length, Math.max(0, r.at + by)) }); }, [stopPlaying]);
  const endReview = useCallback(() => {
    stopPlaying();
    if (review) anchor.current = review.keys[Math.min(review.at, review.keys.length - 1)] ?? null;
    setReview(null);
    setFixing(null);
  }, [stopPlaying, review]);
  // A clip deleted meanwhile has nothing left to look at.
  useLayoutEffect(() => {
    if (!review || !stored) return;
    const keys = review.keys.filter((k) => stored.some((r) => r.key === k));
    if (keys.length !== review.keys.length) setReview(keys.length ? { keys, at: Math.min(review.at, keys.length) } : null);
  }, [review, stored]);

  const all = useMemo(() => tally(rows.map((r) => r.status)), [rows]);
  const some = useMemo(() => tally(chosen.map((r) => r.status)), [chosen]);
  return {
    rows, all, some, chosen, picked, pick, choose, chooseNone, bar, setBar, anchor, copying, setCopying, filter, setFilter, query, setQuery, scroll, into, bulk, setBulk,
    did, tell, batch, pasteLook, undo, canUndo, fix, fine,
    arriving, arrived, setArrived, bring, stopBringing, find,
    playing, play, stopPlaying, saving, onWay, save, resume,
    review, startReview, step, endReview, fixing, setFixing,
  };
}
export type Wall = ReturnType<typeof useWall>;
