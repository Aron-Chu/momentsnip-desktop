import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ConfirmDialog from '../features/quickEditor/ConfirmDialog';
import EngineNotices from '../features/quickEditor/EngineNotices';
import { cutQuietGaps, zapNeedsConfirm } from '../features/quickEditor/deck';
import { keepEditsMs } from '../features/quickEditor/editStore';
import type { PickedRef } from '../features/quickEditor/EditorTimeline';
import { questionCopy } from '../features/quickEditor/engineQuestions';
import { inDesktop } from '../features/quickEditor/here';
import { placedBoxes, type WallState } from '../features/quickEditor/formats';
import { FX, LOOK_ROWS } from '../features/quickEditor/fx/catalog';
import {
  cutOutputRange, findLoudestWindow, followFreezes, getOutputDimensions, keptSourceRanges, outputTimeToSourceTime, pushHistoryState, segmentOutputSpans, totalOutputDuration, type CaptionLine, type QuickEditorState,
} from '../features/quickEditor/model';
import { showKeyHints, singleKeysOn } from '../features/quickEditor/singleKeys';
import { collection, templateVariant, withPlaced } from '../features/quickEditor/templates';
import { expectVideo, originOf, watchFinished } from '../beta/desktop';
import { receiveClip } from '../beta/transfer';
import { downloadBlob, useQuickEditor } from '../pages/QuickEditor';
import AccountSheet, { AccountButton } from './AccountSheet';
import { accountsBuilt, clearNews, startAccounts, useAccount } from './account';
import Check from './Check';
import { isCaptioned, runChecks, inOne } from './checks';
import Clips, { useClips, type Example } from './Clips';
import EditorPlace, { TOOLS, type Tool } from './Editor';
import Finish from './Finish';
import { SuIcon, TiltupMark, type IconName } from './icons';
import Looks from './Looks';
import { Glow } from './media';
import Palette, { type Command } from './Palette';
import { Shelf } from './Front';
import { called, canCaption, type Change, type Place } from './parts';
import { captioning } from '../features/quickEditor/captionNews';
import PostPlace from './PostPlace';
import { writePost, type PostText } from './post';
import { postingBuilt, reportOutcome } from './posting';
import { getPrefs, needsCamera, startWith } from './prefs';
import { addFx, isSteady, makeReady } from './ready';
import Settings, { settingRows, usePrefs } from './Settings';
import { canKeepHandles, pickVideo, putOnShelf, still } from './shelf';
import { TakesPick, TakesWait, type Landing, type Moment } from './Compare';
import { openRecipes, packRecipes } from './kept';
import { TakesResult } from './TakesPlace';
import { cook, makeTakes, plain, withLines, type Clip, type Offer, type Recipe } from './takes';
import './studio.css';

const PLACES: ReadonlyArray<[Place, string, IconName]> = [
  ['clips', 'Clips', 'grid'], ['editor', 'Editor', 'cut'], ['looks', 'Looks', 'looks'], ['check', 'Check', 'check'], ['post', 'Post', 'send'],
];

function placeNow(): Place {
  if (new URLSearchParams(location.search).has('posting')) return 'post';
  return PLACES.find(([id]) => `#${id}` === location.hash)?.[0] ?? 'clips';
}

/* ---------- The words for each clip, kept in this browser ---------- */

const POSTS = 'tiltup.post.v1';
type Written = Record<string, { post: PostText; at: number }>;
function readWritten(): Written {
  try {
    const rows = Object.entries(JSON.parse(localStorage.getItem(POSTS) ?? '{}') as Written)
      .filter(([, row]) => row?.at > Date.now() - keepEditsMs() && typeof row.post?.title === 'string' && typeof row.post.caption === 'string' && Array.isArray(row.post.tags));
    return Object.fromEntries(rows.sort((a, b) => b[1].at - a[1].at).slice(0, 40));
  } catch {
    return {};
  }
}

/** Which clip is picked is not part of what comes out, so it doesn't make a file out of date. */
const outcome = (state: QuickEditorState): string => JSON.stringify({ ...state, selectedSegmentId: null });

/**
 * What the Editor place shows. A new clip has nothing decided yet. After that it is the versions to
 * pick from, the one that was picked with its switches, or the editor itself.
 */
type Step = { file: File | null; kind: 'new' | 'pick' | 'picked' | 'edit'; offers: readonly Offer[]; /** Where the versions were asked for. */ from: 'new' | 'picked' | 'edit' };

export default function Studio({ examples }: { examples?: readonly Example[] }) {
  const example = examples?.[0];
  /** The open clip before anything was done to it. */
  const fresh = useRef<{ state: QuickEditorState; wall: WallState } | null>(null);
  /** Every version picked for this clip, by the edit it made, so Undo and a reload find its switches again. */
  const recipes = useRef<{ file: File | null; all: Map<string, Recipe> }>({ file: null, all: new Map() });
  const ed = useQuickEditor(
    useCallback((start: QuickEditorState) => (fresh.current = startWith(getPrefs(), start)), []),
    // The latest are the ones Undo can come back to.
    useCallback(() => packRecipes([...recipes.current.all.values()].reverse()), []),
  );
  const prefs = usePrefs();
  const { state, sourceFile } = ed;
  const { rows, ready: looked, refresh } = useClips();
  const [place, setPlace] = useState<Place>(placeNow);
  const [tool, setTool] = useState<Tool>('layout');
  const [sheet, setSheet] = useState<'panel' | 'right' | null>(null);
  const [picked, setPicked] = useState<PickedRef | null>(null);
  const [note, setNote] = useState('');
  const [look, setLook] = useState(collection[1].id);
  const [finding, setFinding] = useState(false);
  /** Words typed into the find box, handed to the box that carries requests out. */
  const [request, setRequest] = useState<{ n: number; words: string } | null>(null);
  const [setting, setSetting] = useState<string | null>(null);
  const [account, setAccount] = useState(false);
  const { news } = useAccount();
  const [dropping, setDropping] = useState(false);
  const [moving, setMoving] = useState<number | null>(null);
  const [written, setWritten] = useState<Written>(readWritten);
  const [made, setMade] = useState<{ file: File; from: string; video: Blob; name: string; saved: boolean } | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  const taken = useCallback(() => setWanted(null), []);
  const main = useRef<HTMLElement>(null);
  const handles = useRef(new WeakMap<File, FileSystemFileHandle>());
  const placeRef = useRef(place);
  placeRef.current = place;

  const go = useCallback((next: Place) => {
    setPlace(next);
    setSheet(null);
    if (location.hash !== `#${next}`) history.pushState(null, '', `${location.pathname}#${next}`);
  }, []);
  useEffect(() => {
    const back = () => setPlace(placeNow());
    window.addEventListener('popstate', back);
    showKeyHints();
    if (postingBuilt) reportOutcome();
    return () => window.removeEventListener('popstate', back);
  }, []);
  useEffect(() => (accountsBuilt ? startAccounts() : undefined), []);
  // Said once over the page. With the sheet open it is said there, and stays.
  useEffect(() => {
    if (!news || account) return;
    const timer = window.setTimeout(clearNews, 9000);
    return () => window.clearTimeout(timer);
  }, [news, account]);
  const { setIsPlaying, setMode, mode } = ed;
  useEffect(() => { if (place !== 'editor' && place !== 'check') setIsPlaying(false); }, [place, setIsPlaying]);
  // The boxes are always on the original here, so there is no separate screen for placing them.
  useEffect(() => { if (mode !== 'preview') setMode('preview'); }, [mode, setMode]);

  /* ---------- Changing the edit ---------- */

  const { history: steps, setHistory, setApplied, lastTweakRef } = ed;
  const change: Change = useCallback((text, next) => {
    if (next === steps.present) return;
    const result = pushHistoryState(steps, next);
    lastTweakRef.current = null;
    setHistory((prev) => (prev === steps ? result : prev));
    setApplied({ past: result.past, text });
  }, [steps, setHistory, setApplied, lastTweakRef]);

  const removePicked = () => {
    if (!picked) return;
    const { id, kind } = picked;
    setPicked(null);
    if (kind === 'effect') change('Effect removed', followFreezes(state, { ...state, effects: state.effects.filter((e) => e.id !== id) }));
    if (kind === 'caption') change('Caption removed', { ...state, captions: { ...state.captions, lines: state.captions.lines.filter((l) => l.id !== id) } });
    if (kind === 'sticker') change('Sticker removed', { ...state, stickers: state.stickers.filter((s) => s.id !== id) });
    if (kind === 'clip') {
      const span = segmentOutputSpans(state)[state.segments.findIndex((s) => s.id === id)];
      if (span && state.segments.length > 1) change('Part removed', cutOutputRange(state, span.start, span.end));
    }
    if (kind === 'sfx') change('Sound removed', { ...state, audio: { ...state.audio, sfxCues: state.audio.sfxCues.filter((c) => c.id !== id) } });
  };
  const there = picked && (picked.kind === 'clip' ? state.segments : picked.kind === 'effect' ? state.effects : picked.kind === 'caption' ? state.captions.lines : picked.kind === 'sticker' ? state.stickers : state.audio.sfxCues).some((x) => x.id === picked.id);
  useEffect(() => { if (picked && !there) setPicked(null); }, [picked, there]);

  const loudest = useMemo(() => (ed.sourceAudio ? findLoudestWindow(ed.sourceAudio.getChannelData(0), ed.sourceAudio.sampleRate, keptSourceRanges(state.segments)) : null), [ed.sourceAudio, state.segments]);

  /* ---------- The versions of a new clip ---------- */

  const [step, setStep] = useState<Step>({ file: null, kind: 'new', offers: [], from: 'new' });
  const opened = useRef<typeof ed.savedWith>(null);
  const moment = useRef<Moment>({ id: null, source: null, playing: false });
  const landing = useRef<Landing | null>(null);
  if (recipes.current.file !== sourceFile) recipes.current = { file: sourceFile, all: new Map() };
  // Where the last clip was means nothing to this one. The screen it was on says where that was as it goes, so this comes after.
  useLayoutEffect(() => {
    moment.current = { id: null, source: null, playing: false };
    landing.current = null;
  }, [sourceFile]);
  if (ed.savedWith && ed.savedWith !== opened.current && ed.savedWith.file === sourceFile) {
    opened.current = ed.savedWith;
    recipes.current.all = new Map([...openRecipes(ed.savedWith.recipe), ...recipes.current.all]);
  }
  const edited = useMemo(() => outcome(state), [state]);
  const recipe = useMemo(() => recipes.current.all.get(plain(state)), [state, sourceFile, ed.savedWith]); // eslint-disable-line react-hooks/exhaustive-deps
  /** The latest goes last, so it is the first to be kept. */
  const remember = (result: QuickEditorState, made: Recipe) => {
    const key = plain(result);
    recipes.current.all.delete(key);
    recipes.current.all.set(key, made);
  };
  const heard = Boolean(sourceFile && (ed.saveSession || ed.saveFailed) && ed.sourceSound && ed.silencesReady && ed.timelineReady());
  const offersFrom = (base: Clip['base'], wall: WallState): Offer[] => {
    const { sourceAudio: sound } = ed;
    const kept = keptSourceRanges(base.segments);
    const { even, quiet, layout } = getPrefs();
    return makeTakes({
      base, wall, sourceAspect: ed.sourceAspect, silences: ed.silencesNow(), hasSound: Boolean(sound), prefs: { even, quiet, layout },
      loudest: sound ? findLoudestWindow(sound.getChannelData(0), sound.sampleRate, kept) : null,
      ...(sound && isSteady(sound.getChannelData(0), sound.sampleRate, kept) ? { steady: true } : {}),
    });
  };
  const mine: Step = step.file === sourceFile ? step : { file: sourceFile, kind: 'new', offers: [], from: 'new' };
  const toStep = (next: Partial<Step>) => setStep({ ...mine, ...next });
  const asOpened = Boolean(fresh.current) && edited === outcome(fresh.current!.state);
  const untouched = asOpened && !steps.past.length && !steps.future.length;
  // Decided once for each clip, when its sound has been heard and any saved edit has been answered for.
  const deciding = mine.kind === 'new' && Boolean(sourceFile) && !ed.restoreOffer && prefs.first === 'three' && !needsCamera(prefs);
  useEffect(() => {
    // A version picked before opens as it was left. Its other versions are made once its sound has been heard.
    if (mine.kind === 'new' && recipe && !ed.restoreOffer) { toStep({ kind: 'picked' }); return; }
    if (mine.kind === 'picked' && !mine.offers.length && heard) { toStep({ offers: offersFrom(fresh.current!.state, fresh.current!.wall) }); return; }
    if (mine.kind !== 'new' || !heard || ed.restoreOffer) return;
    const offers = deciding && untouched ? offersFrom(fresh.current!.state, fresh.current!.wall) : [];
    toStep(offers.length > 1 ? { kind: 'pick', offers } : { kind: 'edit' });
  }); // It settles after one pass: the step is no longer new.
  /** Captions made for the clip as it opened, so every new set of versions has them too. */
  const spoken = useRef<{ file: File; lines: CaptionLine[] } | null>(null);
  const view = !sourceFile ? 'edit'
    : mine.kind === 'new' ? (recipe && !ed.restoreOffer ? 'picked' : deciding && (!heard || untouched) ? 'wait' : 'edit')
      // Undo can go back past the pick: to the versions, or to the edit that was there before.
      : mine.kind === 'picked' && !recipe ? (asOpened && mine.offers.length > 1 ? 'pick' : 'edit') : mine.kind;
  // Undo can lead back to the versions while the picked one is playing.
  useEffect(() => { if (view === 'pick') setIsPlaying(false); }, [view, setIsPlaying]);
  // The button that moved here is gone, so the keyboard starts again from the top of the new place.
  const lost = `${place} ${view} ${Boolean(ed.restoreOffer)} ${Boolean(ed.question)} ${Boolean(ed.fontNews.problem)} ${ed.exportModalOpen}`;
  const closed = useRef(false);
  useEffect(() => {
    // A dialog gives the keyboard back first, to a button that may be gone by then.
    const after = closed.current && !ed.exportModalOpen;
    closed.current = ed.exportModalOpen;
    const look = requestAnimationFrame(() => {
      const held = document.activeElement;
      // A closing dialog can hand the keyboard to a button that has just been hidden. That one is lost too.
      if ((held && held !== document.body && held.checkVisibility()) || document.querySelector('dialog[open]')) return;
      ((after && main.current?.querySelector<HTMLElement>('.tk-end button')) || main.current)?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(look);
  }, [lost, ed.exportModalOpen]);
  const toEditor = useCallback(() => { setStep((was) => ({ file: sourceFile, kind: 'edit', offers: was.offers, from: 'edit' })); go('editor'); }, [sourceFile, go]);
  const pickAgain = () => {
    if (!fresh.current) return;
    // The shape, the camera and any words are the person's own, so they stay. The cuts and effects start again.
    const { state: start } = fresh.current;
    const whole = JSON.stringify(keptSourceRanges(state.segments)) === JSON.stringify(keptSourceRanges(start.segments));
    const lines = whole && state.captions.lines.length ? state.captions.lines : spoken.current?.file === sourceFile ? spoken.current.lines : start.captions.lines;
    const offers = offersFrom({ ...start, aspect: state.aspect, camRect: state.camRect, captions: { ...(whole ? state : start).captions, lines } }, ed.wall);
    if (offers.length < 2) { setNote('There’s only one version to make from this clip.'); return; }
    setNote('');
    // The version being shown says where it was as it goes. The editor stays, so it is asked here.
    if (view === 'edit') moment.current = { id: moment.current.id, source: asOpened && ed.playhead.get() < 0.05 ? null : outputTimeToSourceTime(state, ed.playhead.get()).sourceTime, playing: place === 'editor' && ed.isPlaying };
    toStep({ kind: 'pick', offers, from: view === 'picked' ? 'picked' : 'edit' });
    go('editor');
  };
  const applyRecipe = (next: Recipe, text: string, live = false) => {
    const { state: result } = cook(next);
    remember(result, next);
    if (live) { ed.replace(() => result); return; }
    if (outcome(result) !== edited) change(text, result);
    toStep({ kind: 'picked' });
  };

  const pickOne = (offer: Offer | null, from: Landing) => {
    ed.playhead.set(from.time);
    if (offer) { landing.current = from; applyRecipe(offer.recipe, `${offer.name} picked`); return; }
    // The original is the clip as it opened, with the shape and the captions the person already chose.
    const { base } = mine.offers[0].recipe.clip;
    if (outcome(base) !== edited) change('Original picked', base);
    toEditor();
  };

  // Captions are timed on the clip as it opened, and each version then cuts them along with the video.
  const captionsMade = useRef<(clip: Clip, lines: CaptionLine[]) => void>(() => {});
  captionsMade.current = (clip, lines) => {
    if (!sourceFile) return;
    spoken.current = { file: sourceFile, lines };
    const base = { ...clip.base, captions: { ...clip.base.captions, lines } };
    toStep({ offers: makeTakes({ ...clip, base }) });
    if (recipe) {
      const next = withLines(recipe, lines);
      const { state: result } = cook(next);
      remember(result, next);
      change('Captions added', result);
    } else if (view === 'edit') {
      if (asOpened) change('Captions added', { ...state, captions: { ...state.captions, enabled: true, lines } });
      else setNote('Your captions are ready, but the clip has changed since. Make them again, which is quicker this time.');
    }
  };
  const makeCaptions = () => {
    const clip = recipe?.clip ?? mine.offers[0]?.recipe.clip;
    if (captioning(ed.captionStatus).busy || view === 'edit' || !clip) ed.autoCaptions();
    else ed.captionEdit(clip.base, (lines) => captionsMade.current(clip, lines));
  };

  // Someone who asked for new clips without the quiet gets it once, on a clip with no edit of its own yet.
  const quietFor = useRef<File | null>(null);
  const settled = Boolean(sourceFile && ed.sourceAudio && ed.silencesReady && ed.saveSession && ed.timelineReady());
  useEffect(() => {
    if (!settled || view !== 'edit' || quietFor.current === sourceFile) return;
    quietFor.current = sourceFile;
    const quiet = ed.deadAir.seconds;
    if (getPrefs().quiet !== 'cut' || ed.saveSession?.revision !== null || steps.past.length || quiet < 0.3) return;
    if (zapNeedsConfirm(quiet, totalOutputDuration(state))) setNote(`${quiet.toFixed(1)} s of this clip is quiet. That’s over a third, so nothing was cut.`);
    else change(`Cut ${quiet.toFixed(1)} s of quiet`, cutQuietGaps(state, ed.silences));
  }, [settled, view, sourceFile, ed.deadAir.seconds, ed.saveSession, ed.silences, steps, state, change]);

  /* ---------- Opening a clip ---------- */

  const { dropFile, chooseFile } = ed;
  const take = useCallback((file: File, handle?: FileSystemFileHandle) => {
    if (file.type && !file.type.startsWith('video/')) { setNote('That isn’t a video. Choose an MP4, MOV or WebM file.'); return; }
    if (handle) handles.current.set(file, handle);
    setNote('');
    dropFile(file);
  }, [dropFile]);
  const open = useCallback(() => {
    if (!canKeepHandles()) { chooseFile(); return; }
    void pickVideo().then((got) => { if (got) take(got.file, got.handle); });
  }, [chooseFile, take]);
  const had = useRef(false);
  const kept = useRef<{ file: File | null; name: string }>({ file: null, name: '' });
  useEffect(() => {
    // A video that couldn't be read is closed again. The way to another one is on the first page.
    if (!sourceFile) { if (had.current) go('clips'); had.current = false; return; }
    had.current = true;
    // It took the last clip's place at once. What was done to that one is safe, and this says where.
    if (kept.current.file && kept.current.file !== sourceFile && kept.current.name) setNote(`Your edit of “${kept.current.name}” is kept under Clips.`);
    setPicked(null);
    setMade(null);
    setTool('layout');
    go('editor');
  }, [sourceFile, go]);
  useEffect(() => {
    // On the way to the next clip there is nothing saved for a moment, and the last answer stands.
    if (sourceFile && ed.saveSession) kept.current = { file: sourceFile, name: !ed.saveFailed && steps.past.length && !asOpened ? sourceFile.name.replace(/\.[^.]+$/, '') : '' };
  }, [sourceFile, ed.saveSession, ed.saveFailed, steps, asOpened]);

  useEffect(() => {
    const files = (e: DragEvent) => e.dataTransfer?.types.includes('Files');
    let depth = 0;
    const enter = (e: DragEvent) => { if (files(e)) { depth += 1; setDropping(true); } };
    const leave = (e: DragEvent) => { if (files(e) && --depth <= 0) { depth = 0; setDropping(false); } };
    const over = (e: DragEvent) => { if (files(e)) e.preventDefault(); };
    const drop = (e: DragEvent) => {
      depth = 0;
      setDropping(false);
      if (!files(e) || e.defaultPrevented) return;
      e.preventDefault();
      const all = e.dataTransfer!.files;
      if (document.querySelector('dialog[open]')) return;
      if (all.length !== 1) { setNote('Drop one video at a time.'); return; }
      const item = e.dataTransfer!.items[0] as DataTransferItem & { getAsFileSystemHandle?: () => Promise<FileSystemHandle | null> };
      const file = all[0];
      void Promise.resolve(item.getAsFileSystemHandle?.()).catch(() => null)
        .then((h) => take(file, h?.kind === 'file' ? (h as FileSystemFileHandle) : undefined));
    };
    const paste = (e: ClipboardEvent) => {
      const at = e.target as HTMLElement | null;
      if (at?.closest?.('input, textarea, [contenteditable], dialog') || document.querySelector('dialog[open]')) return;
      const all = Array.from(e.clipboardData?.files ?? []);
      if (!all.length) return;
      e.preventDefault();
      if (all.length === 1 && all[0].type.startsWith('video/')) take(all[0]);
      else setNote('Paste one video file, or use Open a clip.');
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', over);
    window.addEventListener('drop', drop);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', over);
      window.removeEventListener('drop', drop);
      window.removeEventListener('paste', paste);
    };
  }, [take]);

  // Momentsnip hands its clip to the window it opened, once.
  const asked = useRef(false);
  useEffect(() => {
    if (!inDesktop || asked.current || location.hash === '#choose') return;
    asked.current = true;
    setMoving(0);
    receiveClip(setMoving).then((file) => take(file))
      .catch((why) => setNote(typeof why === 'string' ? why : 'The clip couldn’t be opened here. Choose your saved MP4 to continue.'))
      .finally(() => setMoving(null));
  }, [take]);

  useEffect(() => { if (inDesktop) watchFinished().catch((err) => console.error('No news of finished videos.', err)); }, []);

  /* ---------- The file and the words ---------- */

  const { exportResults, stateRef, downloadedAt, applied, history: edits } = ed;
  useEffect(() => { if (applied && applied.past === edits.past) called.set(edits.present, applied.text); }, [applied, edits]);
  useEffect(() => {
    const last = Object.entries(exportResults).pop();
    if (!last || !sourceFile) return;
    const [name, { blob: video }] = last;
    setMade({ file: sourceFile, from: outcome(stateRef.current), video, name, saved: false });
  }, [exportResults, sourceFile, stateRef]);
  // Asking for the video is asking for the file, so it goes to the downloads as soon as it is made.
  const handed = useRef<Blob | null>(null);
  const { handleDownload } = ed;
  useEffect(() => {
    const last = Object.entries(exportResults).pop();
    if (!last) return;
    const [name, { blob }] = last;
    if (handed.current === blob) return;
    handed.current = blob;
    expectVideo(name);
    handleDownload(name);
  }, [exportResults, handleDownload]);
  useEffect(() => { setMade((m) => (m && !m.saved && downloadedAt[m.name] ? { ...m, saved: true } : m)); }, [downloadedAt]);
  const download = () => {
    if (!made) return;
    expectVideo(made.name);
    downloadBlob(made.video, made.name);
    setMade({ ...made, saved: true });
  };
  const now = useMemo(() => (made ? outcome(state) : ''), [made, state]);
  const exported = Boolean(made && made.file === sourceFile && made.from === now);
  const saved = exported && Boolean(made?.saved);

  // The words go with the saved edit, so a renamed copy of the video still finds them. Until that edit has a key, the file stands in.
  const fileKey = sourceFile ? `${sourceFile.name}|${sourceFile.size}|${sourceFile.lastModified}` : '';
  const savedKey = ed.saveSession?.key ?? fileKey;
  const clipKey = written[savedKey] ? savedKey : written[fileKey] ? fileKey : savedKey;
  const auto = useMemo(() => writePost(sourceFile?.name ?? '', state.captions.lines.map((l) => l.text), state.hookHeadline), [sourceFile, state.captions.lines, state.hookHeadline]);
  const post = written[clipKey]?.post ?? auto;
  const keep = (next: Written) => {
    setWritten(next);
    try { localStorage.setItem(POSTS, JSON.stringify(next)); } catch { /* The words last until the tab closes. */ }
  };
  useEffect(() => {
    const cleared = () => { try { localStorage.removeItem(POSTS); } catch { /* Nothing was kept. */ } setWritten({}); };
    window.addEventListener('tiltup:edits-cleared', cleared);
    return () => window.removeEventListener('tiltup:edits-cleared', cleared);
  }, []);

  /* ---------- A picture and a label for the Clips page ---------- */

  const key = ed.saveSession?.key;
  const facts = useRef({ silences: ed.silences, missing: ed.missingBoxes, size: ed.sourceSize, hasSound: Boolean(ed.sourceAudio), blocked: ed.cannotMake || null, font: ed.fontNews.problem });
  facts.current = { silences: ed.silences, missing: ed.missingBoxes, size: ed.sourceSize, hasSound: Boolean(ed.sourceAudio), blocked: ed.cannotMake || null, font: ed.fontNews.problem };
  const { videoEl, previewCanvasRef } = ed;
  useEffect(() => {
    if (!key || !sourceFile) return;
    const timer = window.setTimeout(() => {
      const label = saved ? 'Exported' : asOpened || runChecks({ state, ...facts.current }).some((r) => r.as === 'warn') ? 'Editing' : 'Ready';
      void Promise.all([still(videoEl, 720), still(previewCanvasRef.current, 480)]).then(([wide, tall]) => putOnShelf(key, {
        state: label, ...(wide ? { wide } : {}), ...(tall ? { tall } : {}), ...(handles.current.has(sourceFile) ? { handle: handles.current.get(sourceFile) } : {}), origin: originOf(sourceFile),
      })).then(() => { if (placeRef.current === 'clips') refresh(); });
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [key, sourceFile, state, saved, asOpened, videoEl, previewCanvasRef, refresh]);

  /* ---------- Keys ---------- */

  const viewRef = useRef<string>(view);
  viewRef.current = view;
  const act = useRef({ split: ed.handleSplit, remove: () => {}, step: (_: number) => {} });
  act.current = {
    split: ed.handleSplit,
    remove: () => (picked ? removePicked() : ed.handleDelete()),
    step: (by) => { ed.setIsPlaying(false); ed.handleSeek(Math.min(totalOutputDuration(state), Math.max(0, ed.playhead.get() + by / state.fps))); },
  };
  useEffect(() => {
    const typing = (e: KeyboardEvent) => (e.target as HTMLElement | null)?.closest?.('input:not([type=range], [type=checkbox]), textarea, select, [contenteditable]');
    // The old screen's P has nothing to open here.
    const first = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open]:not(.pal)')) return;
        e.preventDefault();
        setFinding((on) => !on);
      } else if (e.key.toLowerCase() === 'p' && !e.ctrlKey && !e.metaKey && !e.altKey && !typing(e)) e.preventDefault();
    };
    const last = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.ctrlKey || e.metaKey || e.altKey || typing(e) || document.querySelector('dialog[open]')) return;
      if (placeRef.current !== 'editor' || viewRef.current !== 'edit' || !singleKeysOn()) return;
      const k = e.key.toLowerCase();
      if (k === 's') act.current.split();
      else if (k === 'delete' || k === 'backspace') act.current.remove();
      else if (k === ',' || k === '.') act.current.step(k === '.' ? 1 : -1);
      else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', first, true);
    window.addEventListener('keydown', last);
    return () => { window.removeEventListener('keydown', first, true); window.removeEventListener('keydown', last); };
  }, []);

  const openTool = (id: Tool) => { setTool(id); toEditor(); setSheet('panel'); };
  // What was asked for may only be on the page after the next paint.
  const focusSoon = (what: string) => requestAnimationFrame(() => requestAnimationFrame(() => document.querySelector<HTMLElement>(what)?.focus()));
  const commands = useMemo((): Command[] => {
    if (!finding) return [];
    const ready = Boolean(sourceFile) && ed.timelineReady();
    const inEditor = (run: () => void) => () => { run(); toEditor(); };
    return [
      ...(sourceFile ? [{ id: 'now', name: sourceFile.name.replace(/\.[^.]+$/, ''), kind: 'Open now', icon: 'folder', words: 'clip video current', run: toEditor } as Command] : []),
      { id: 'open', name: sourceFile ? 'Open another clip' : 'Open a clip', kind: 'Do', icon: 'plus', words: 'new import file video', run: open },
      ...(ready ? [
        { id: 'ready', name: 'Make it ready', kind: 'Do', icon: 'wand', words: 'auto everything', run: inEditor(() => {
          const made = makeReady(state, { silences: ed.silences, loudest }, prefs.shape);
          if (made.done.length) change(inOne(made.done), made.state);
          else setNote(made.left[0] ?? 'There’s nothing left to do. It’s ready.');
        }) },
        { id: 'takes', name: 'See the versions', kind: 'Do', icon: 'copy', words: 'three takes finished automatic pick compare original', run: pickAgain },
        { id: 'quiet', name: 'Cut the quiet gaps', kind: 'Do', icon: 'cut', words: 'silence pauses dead air', run: inEditor(() => {
          if (ed.deadAir.seconds < 0.1) setNote('There are no quiet gaps left to cut.');
          else change('Cut the quiet', cutQuietGaps(state, ed.silences));
        }) },
        { id: 'split', name: 'Split at the playhead', kind: 'Do', icon: 'split', words: 'cut', keys: 'S', run: inEditor(ed.handleSplit) },
        { id: 'play', name: ed.isPlaying ? 'Pause' : 'Play', kind: 'Do', icon: ed.isPlaying ? 'pause' : 'play', keys: 'Space', run: inEditor(ed.togglePlay) },
        { id: 'headline', name: 'Put a headline on screen', kind: 'Do', icon: 'words', words: 'add text title', run: () => { openTool('captions'); focusSoon('.panel input[name="headline"]'); } },
        { id: 'volume', name: 'Change the volume', kind: 'Do', icon: 'sound', words: 'louder quieter mute sound', run: () => openTool('sound') },
        { id: 'music', name: 'Add music', kind: 'Do', icon: 'sound', words: 'song audio', run: () => openTool('sound') },
        ...(canCaption(ed) && !captioning(ed.captionStatus).busy && view !== 'wait' ? [{ id: 'hear', name: 'Make captions from what’s said', kind: 'Do', icon: 'cap', words: 'auto automatic speech subtitles transcribe', run: () => { if (place !== 'editor') toEditor(); makeCaptions(); } }] : []),
        { id: 'subs', name: 'Import subtitles', kind: 'Do', icon: 'cap', words: 'srt vtt captions', run: () => openTool('captions') },
      ] as Command[] : []),
      ...(ready && ed.history.past.length ? [{ id: 'undo', name: 'Undo', kind: 'Do', icon: 'undo', keys: 'Ctrl Z', run: ed.undo } as Command] : []),
      ...(ready && ed.history.future.length ? [{ id: 'redo', name: 'Redo', kind: 'Do', icon: 'redo', keys: 'Ctrl Y', run: ed.redo } as Command] : []),
      ...PLACES.map(([id, name, icon]): Command => ({ id: `go-${id}`, name, kind: 'Go to', icon, words: id === 'check' ? 'export mp4 download' : id === 'post' ? 'title caption hashtags schedule upload' : id === 'looks' ? 'templates theme style' : '', run: () => go(id) })),
      ...(ready ? TOOLS.map(([id, name, icon]): Command => ({ id: `tool-${id}`, name, kind: 'Tool', icon, words: id === 'captions' ? 'add text subtitles' : id === 'color' ? 'brightness brighter darker' : '', run: () => openTool(id) })) : []),
      ...settingRows().map(([name, icon, words, at]): Command => ({ id: `set-${at}`, name, kind: 'Setting', icon, words: `settings ${words}`, run: () => requestAnimationFrame(() => setSetting(at)) })),
      ...(ready ? [{ id: 'remix', name: 'Try other versions', kind: 'Do', icon: 'wand', words: 'remix ideas', run: () => ed.openProposal('remix') } as Command] : []),
      ...(rows ?? []).filter((r) => !sourceFile || r.key !== savedKey).map((r): Command => ({ id: `clip-${r.key}`, name: r.name.replace(/\.[^.]+$/, ''), kind: 'Clip', icon: 'folder', words: 'saved edit open', run: () => { go('clips'); setWanted(r.key); } })),
      ...(ready ? FX.map((s): Command => ({ id: `fx-${s.id}`, name: s.name, kind: 'Effect', icon: 'zap', words: `${s.group} ${s.blurb}`, run: () => {
        const added = addFx(state, s, ed.playhead.get());
        if (added.error) { ed.setErrorBanner(added.error); return; }
        change(`${s.name} added`, added.state);
        toEditor();
      } })) : []),
      ...(ready ? LOOK_ROWS.map(([lookId, name]): Command => ({ id: `color-${lookId}`, name, kind: 'Color', icon: 'color', words: 'color look filter', run: () => { change(lookId === 'none' ? 'Color look removed' : `${name} color`, { ...state, colorLook: lookId }); openTool('color'); } })) : []),
      ...(ready ? collection.map((c): Command => ({ id: `look-${c.id}`, name: c.recipe.name, kind: 'Look', icon: 'looks', words: `${c.group} ${c.description}`, run: () => {
        // Its cuts take footage out, so what goes is shown before anything is picked.
        if (c.recipe.shots.length) { setLook(c.id); go('looks'); return; }
        const v = templateVariant(state, withPlaced(c.recipe, placedBoxes(state, ed.wall)));
        if (v.disabled) { ed.setErrorBanner(v.disabled); return; }
        change(`${c.recipe.name} look`, v.state);
        toEditor();
      } })) : []),
    ];
  }, [finding, sourceFile, state, change, go, toEditor, open, rows, prefs.shape, ed.isPlaying]); // eslint-disable-line react-hooks/exhaustive-deps

  const shelf = useMemo(() => ({ still: example?.still, dropping, rows: rows ?? [], open: (key: string) => { go('clips'); setWanted(key); } }), [example?.still, dropping, rows, go]);
  const make = () => ed.makeFromReview(isCaptioned(state), prefs.quality === 'smaller');
  const save = () => (exported ? download() : make());
  const job = ed.exportJobs[0] ?? null;
  // Nothing to fix means nothing to stop for: the check shows behind the video being made.
  const finish = () => {
    go('check');
    const rows = runChecks({ state, silences: ed.silences, missing: ed.missingBoxes, size: ed.sourceSize, hasSound: Boolean(ed.sourceAudio), blocked: ed.cannotMake || null, font: ed.fontNews.problem });
    if (!exported && !rows.some((r) => r.as === 'warn') && ed.timelineReady()) make();
  };
  const say = useCallback((words: string) => {
    setPicked(null);
    toEditor();
    // On a phone the answer is on the fixes sheet.
    setSheet('right');
    setRequest((was) => ({ n: (was?.n ?? 0) + 1, words }));
  }, [toEditor]);
  const reset = () => {
    const start = fresh.current?.state;
    if (!start || asOpened) return null;
    change('Back to how it started', start);
    return start;
  };
  const { promptBase, question } = ed;
  const name = sourceFile?.name.replace(/\.[^.]+$/, '') ?? '';
  const places = (label: string, className: string, size: number) => (
    <nav className={className} aria-label={label}>
      {PLACES.map(([id, title, icon]) => <button key={id} type="button" aria-current={place === id ? 'page' : undefined} onClick={() => { ed.setApplied(null); go(id); }}><SuIcon name={icon} size={size} />{title}</button>)}
    </nav>
  );
  return (
    <>
      <div className="su" data-place={place}>
        {prefs.look === 'glass' ? <Glow videoEl={ed.videoEl} sourceUrl={ed.sourceUrl} playhead={ed.playhead} still={rows?.find((r) => r.wide)?.wide ?? example?.still} /> : null}
        <button type="button" className="skip" onClick={() => main.current?.focus()}>Skip to the page</button>
        <header className="top">
          <button type="button" className="brand" aria-label="Tiltup, all clips" onClick={() => go('clips')}><TiltupMark size={26} /><b>Tiltup</b></button>
          {places('Places', 'places', 18)}
          <span className="tname grow" title={sourceFile?.name}>{name}</span>
          <button type="button" className="find" aria-label="Search or do anything" aria-keyshortcuts="Control+K Meta+K" onClick={() => setFinding(true)}><SuIcon name="search" size={17} /><span>Search or do anything</span><kbd>Ctrl K</kbd></button>
          <button type="button" className="su-ib gear" aria-label="Settings" title="Settings" onClick={() => setSetting('')}><SuIcon name="gear" size={19} /></button>
          {accountsBuilt ? <AccountButton onOpen={() => setAccount(true)} /> : null}
          {(place === 'editor' && view === 'edit') || place === 'looks' ? sourceFile ? <button type="button" className="pri" onClick={finish}>Export</button> : null
            // The page already has one main button, so this one stays quiet, and stays away while it would only repeat it.
            : place === 'clips' && (sourceFile || rows?.length) ? <button type="button" className="sec" onClick={open}>New clip</button> : null}
        </header>

        <div className="notes">
          {ed.cannotMake || ed.startWarning ? <p role="status">{ed.cannotMake || ed.startWarning}</p> : null}
          <p role="status">{moving !== null ? (moving === 100 ? 'Preparing your preview…' : `Opening your saved clip from Momentsnip… ${moving}%`) : ed.checking ? 'Checking the video…' : ''}</p>
          <p role="status">{note}</p>
          <EngineNotices sound={ed.sourceSound} saveFailed={ed.saveFailed} newerEdit={ed.newerEdit} font={ed.fontNews.problem} onFont={ed.retryFonts} />
          {ed.errorBanner ? <div role="alert"><span className="grow">{ed.errorBanner}</span><button type="button" className="su-ib" aria-label="Dismiss" onClick={() => ed.setErrorBanner(null)}><SuIcon name="x" size={16} /></button></div> : null}
          {ed.restoreOffer ? (
            <div role="group" aria-label="Saved edit">
              <span className="grow">You’ve edited this clip before.{ed.restoreEdited ? ' Undo brings back what you’ve changed since.' : ''}</span>
              <button type="button" className="sec" onClick={ed.handlePickUp}>Pick up where you left off</button>
              <button type="button" className="sec" onClick={ed.handleStartFresh}>Start fresh</button>
            </div>
          ) : null}
          {ed.musicNotSaved && state.audio.music === null ? <p>Your music wasn’t saved. Add it again.</p> : null}
        </div>

        <input ref={ed.fileInputRef} type="file" accept="video/*" hidden aria-label="Choose a video" onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) take(file);
          e.target.value = '';
        }} />
        {sourceFile ? (
          <video ref={ed.attachVideo} src={ed.sourceUrl ?? undefined} muted playsInline preload="auto" hidden
            onLoadedMetadata={ed.handleLoadedMetadata} onError={ed.handleVideoError} onLoadedData={ed.handleVideoFrame} onSeeked={ed.handleVideoFrame} />
        ) : null}

        <main ref={main} tabIndex={-1}><Shelf.Provider value={shelf}>
          {/* The editor stays in place behind the others: its picture is the one they all show. */}
          <EditorPlace ed={ed} on={place === 'editor' && view === 'edit'} again={recipe ? { label: 'Back to the simple view', run: () => toStep({ kind: 'picked' }) } : { label: 'See the versions', run: pickAgain }} change={change} loudest={loudest} tool={tool} setTool={setTool} sheet={sheet} setSheet={setSheet}
            picked={there ? picked : null} setPicked={setPicked} onRemovePicked={removePicked} onOpen={open} asked={request} ways={{ captions: makeCaptions, post: () => go('post'), save, reset }} />
          {place === 'editor' && view === 'wait' ? <TakesWait onSkip={toEditor} ed={ed} /> : null}
          {place === 'editor' && view === 'pick' ? (
            <TakesPick key={edited} ed={ed} offers={mine.offers} start={moment} undone={mine.kind === 'picked'}
              back={mine.from === 'picked' && recipe ? { label: 'Back to your video', short: 'Back', returns: true, edited: false, run: () => toStep({ kind: 'picked' }) }
                : mine.from === 'edit' && !asOpened ? { label: 'Back to the editor', short: 'Back', returns: true, edited: true, run: toEditor } : { label: 'Skip and edit it myself', short: 'Skip', returns: false, edited: false, run: toEditor }}
              onCaptions={makeCaptions} onPick={pickOne}
              onFrame={(gameRect) => {
                const { clip } = mine.offers[0].recipe;
                toStep({ offers: makeTakes({ ...clip, base: { ...clip.base, gameRect } }) });
              }} />
          ) : null}
          {place === 'editor' && view === 'picked' && recipe ? (
            <TakesResult ed={ed} recipe={recipe} moment={moment} landing={landing} onRecipe={applyRecipe} smaller={prefs.quality === 'smaller'} exported={exported} saved={saved}
              onDownload={download} onPost={() => go('post')} onAgain={pickAgain} onCaptions={makeCaptions} onEditor={(at) => { ed.setApplied(null); if (at) openTool(at); else toEditor(); }} />
          ) : null}
          {place === 'clips' ? <Clips ed={ed} rows={rows} ready={looked} refresh={refresh} examples={examples} wanted={wanted} onWanted={taken} onOpen={open} onResume={take} onContinue={() => go('editor')} onSettings={() => setSetting('keep')} setNote={setNote} /> : null}
          {place === 'looks' ? <Looks ed={ed} change={change} id={look} setId={setLook} onOpen={open} onDone={toEditor} /> : null}
          {place === 'check' ? (
            <Check ed={ed} change={change} smaller={prefs.quality === 'smaller'} post={post} exported={exported} saved={saved} onDownload={download} onOpen={open} onPost={() => go('post')}
              editWith={(what, line) => {
                const caption = line ? state.captions.lines.find((l) => l.id === line) : undefined;
                const at = caption ?? (line ? state.effects.find((e) => e.id === line) : undefined);
                if (at) { setPicked({ kind: caption ? 'caption' : 'effect', id: at.id }); ed.handleSeek(at.start); toEditor(); setSheet('right'); }
                else if (what === 'trim') { toEditor(); setSheet('right'); } else if (what === 'boxes') toEditor(); else openTool(what);
              }} />
          ) : null}
          {place === 'post' ? (
            <PostPlace ed={ed} post={post} exported={exported} saved={saved} onDownload={download} file={made?.video ?? null} onOpen={open} onMake={finish} onCaptions={makeCaptions}
              setPost={(next) => keep({ ...written, [clipKey]: { post: next, at: Date.now() } })}
              rewrite={written[clipKey] ? () => { const { [clipKey]: _, ...rest } = written; keep(rest); } : null} />
          ) : null}
        </Shelf.Provider></main>
        {dropping ? <div className="dropping" aria-hidden="true">Drop it to open</div> : null}
        {accountsBuilt && news && !account ? (
          <div className="toast acct-toast"><span role={news.bad ? 'alert' : 'status'}>{news.text}</span><button type="button" onClick={clearNews}>OK</button></div>
        ) : ed.applied && ed.applied.past === ed.history.past && place !== 'clips' && place !== 'post' && (place !== 'editor' || view === 'edit') ? (
          <div className="toast"><span role="status">{ed.applied.text}</span><button type="button" onClick={ed.undo}>Undo</button></div>
        ) : null}
        {places('Places on a phone', 'tabs-m', 22)}
        <Settings at={setting} ed={ed} rows={rows} still={example?.still} onClose={() => setSetting(null)} onClips={() => go('clips')} onAccount={() => setAccount(true)} refresh={refresh} />
        {accountsBuilt ? <AccountSheet open={account} onClose={() => { setAccount(false); clearNews(); }} onEdits={() => { setSetting(null); go('clips'); }} onPost={() => { setSetting(null); go('post'); }} /> : null}
        <Finish
          open={ed.exportModalOpen} job={job} fps={state.fps} picture={getOutputDimensions(state.aspect)} thumb={ed.exportThumbs[job?.fileName ?? ''] ?? null} progress={ed.exportProgress}
          result={ed.exportResults[job?.fileName ?? ''] ?? null} error={ed.exportError} cancelled={ed.exportCancelled} hasCam={ed.exportHasCam}
          onCancel={ed.cancelExport} onClose={ed.closeReceipt} onDownload={() => { if (job) { expectVideo(job.fileName); handleDownload(job.fileName); } }} onSaveEmote={ed.handleSaveEmote} onNext={ed.nextClip}
          onAgain={() => { ed.closeReceipt(); make(); }} onPost={() => { ed.closeReceipt(); go('post'); }}
        />
      </div>

      <div className="su-dialogs">
        <Palette open={finding} commands={commands} onClose={() => setFinding(false)}
          onSay={sourceFile && ed.timelineReady() ? say : undefined} />
        {promptBase && promptBase.edit === state && promptBase.url === ed.sourceUrl && promptBase.wall === ed.wall ? (
          <ed.EditDialog
            templates={promptBase.kind === 'templates'} hasAudio={Boolean(ed.sourceAudio)} rawSilences={ed.rawSilences} state={state} wall={ed.wall}
            sourceAspect={ed.sourceAspect} sourceUrl={ed.sourceUrl} time={promptBase.time} stickers={ed.stickersMapRef.current} onClose={() => ed.setPromptBase(null)}
            onApply={(base: QuickEditorState, next: QuickEditorState, changes?: readonly string[]) => {
              ed.setPromptBase(null);
              if (!ed.timelineReady() || base !== ed.stateRef.current || promptBase.wall !== ed.wallRef.current) return;
              change(changes?.join(', ') || (promptBase.kind === 'templates' ? 'Look added' : 'Version picked'), next);
              if (promptBase.kind !== 'prompt') ed.playhead.set(0);
            }}
          />
        ) : null}
        <ConfirmDialog
          name={`qe-confirm-${question?.kind ?? 'closed'}`}
          {...(question ? questionCopy(question, ed.restoreEdited) : { title: null, body: '', cancelLabel: '', confirmLabel: '' })}
          onCancel={ed.declineQuestion} onConfirm={ed.answerQuestion}
        />
      </div>
    </>
  );
}
