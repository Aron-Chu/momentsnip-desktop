import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import ConfirmDialog from '../features/quickEditor/ConfirmDialog';
import EngineNotices from '../features/quickEditor/EngineNotices';
import { cutQuietGaps, zapNeedsConfirm } from '../features/quickEditor/deck';
import type { PickedRef } from '../features/quickEditor/EditorTimeline';
import { questionCopy } from '../features/quickEditor/engineQuestions';
import { HELP_PAGE, inDesktop } from '../features/quickEditor/here';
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
import { dropped } from './arrive';
import { going, jobWords, printOf } from './batch';
import { isCaptioned, runChecks, inOne, type FixId } from './checks';
import Clips from './Clips';
import EditorPlace, { TOOLS, type Tool } from './Editor';
import { EditorTop } from './EditorBar';
import Finish from './Finish';
import FinishPanel, { FEED } from './FinishPanel';
import { SuIcon, TiltupMark } from './icons';
import { lookNamed } from './Looks';
import { Glow } from './media';
import Palette, { type Command } from './Palette';
import { Dropping } from './Front';
import { called, canCaption, type Change, type Place } from './parts';
import { captioning } from '../features/quickEditor/captionNews';
import { SourceVideo } from '../features/quickEditor/SourceVideo';
import { writePost, type SiteId } from './post';
import { usePostDraft } from './postDrafts';
import { postingBuilt, reportOutcome } from './posting';
import { getPrefs, needsCamera, startWith } from './prefs';
import { addFx, isSteady, makeReady } from './ready';
import { useClips, type Example } from './rows';
import Settings, { settingRows, usePrefs } from './Settings';
import { canKeepHandles, madeOnShelf, pickVideos, putOnShelf, still, type Picked } from './shelf';
import { TakesPick, TakesWait, type Landing, type Moment } from './Compare';
import { openRecipes, packRecipes } from './kept';
import { TakesResult } from './TakesPlace';
import { SHORTCUTS } from './shortcuts';
import { cook, makeTakes, ownRecipe, plain, withLines, type Clip, type Offer, type Recipe } from './takes';
import Things from './Things';
import { useWall } from './useWall';
import './studio.css';

/** The look a link asked for, such as `#look=noir`. The part after # never leaves the browser. */
const lookNow = (): string => {
  const id = /^#look=([\w-]+)$/.exec(location.hash)?.[1];
  return collection.find((c) => c.id === id)?.id ?? '';
};

type Where = { place: Place; /** Saving and posting are open beside the picture. */ finish: boolean };

/** Older addresses had a page each for Looks, Check and Post. They still lead to where those are now. */
function whereNow(): Where {
  const { hash } = location;
  const finish = ['#finish', '#check', '#post'].includes(hash) || new URLSearchParams(location.search).has('posting');
  return { place: finish || hash === '#editor' || hash === '#looks' || hash.startsWith('#look=') ? 'editor' : hash === '#things' ? 'things' : 'clips', finish };
}

/** Which clip is picked is not part of what comes out, so it doesn't make a file out of date. */
const outcome = (state: QuickEditorState): string => JSON.stringify({ ...state, selectedSegmentId: null });

/**
 * What the Editor place shows. A new clip has nothing decided yet. After that it is the versions to
 * pick from, the one that was picked with its switches, or the editor itself.
 */
type Step = { file: File | null; kind: 'new' | 'pick' | 'picked' | 'edit'; offers: readonly Offer[]; /** Where the versions were asked for. */ from: 'new' | 'picked' | 'edit' };

const NO_EXAMPLES: readonly Example[] = [];

const NOT_PICKED = 'Nothing is picked. Press a part, a caption or an effect on the timeline, then Delete.';
const ONLY_PART = 'This is the only part, so there would be nothing left.';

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
  const { rows, ready: looked, refresh } = useClips(examples ?? NO_EXAMPLES);
  const [where, setWhere] = useState(whereNow);
  // There is nothing to edit without a clip, and the clips are where to get one.
  const place: Place = where.place === 'editor' && !sourceFile ? 'clips' : where.place;
  const [tool, setTool] = useState<Tool>('layout');
  const [sheet, setSheet] = useState<'panel' | 'right' | null>(null);
  const [picked, setPicked] = useState<PickedRef | null>(null);
  const [note, setNote] = useState('');
  const [look, setLook] = useState(lookNow);
  /** A link asked for a look, and no clip has opened since. */
  const linked = useRef(look !== '');
  const [finding, setFinding] = useState(false);
  /** Words typed into the find box, handed to the box that carries requests out. */
  const [request, setRequest] = useState<{ n: number; words: string } | null>(null);
  const [setting, setSetting] = useState<string | null>(null);
  const [account, setAccount] = useState(false);
  const { news } = useAccount();
  const [dropping, setDropping] = useState(false);
  const [moving, setMoving] = useState<number | null>(null);
  const [made, setMade] = useState<{ file: File; from: string; print: string; video: Blob; name: string; saved: boolean; durationUs: number } | null>(null);
  const [wanted, setWanted] = useState<string | null>(null);
  const taken = useCallback(() => setWanted(null), []);
  const main = useRef<HTMLElement>(null);
  const handles = useRef(new WeakMap<File, FileSystemFileHandle>());
  const placeRef = useRef(place);
  placeRef.current = place;

  /** A clip has been opened on this page. */
  const had = useRef(false);

  const go = useCallback((next: Place | 'finish') => {
    setWhere(next === 'finish' ? { place: 'editor', finish: true } : { place: next, finish: false });
    setSheet(null);
    if (location.hash === `#${next}`) return;
    // Finish is over the editor, so closing it leaves no step behind for Back to open it again.
    const closing = location.hash === '#finish' && next === 'editor';
    history[closing ? 'replaceState' : 'pushState'](null, '', `${location.pathname}#${next}`);
  }, []);
  useEffect(() => {
    const back = () => {
      setWhere(whereNow());
      const asked = lookNow();
      if (asked) { setLook(asked); linked.current = !had.current; }
      if (!had.current || (!asked && location.hash !== '#looks')) return;
      setStep((was) => ({ ...was, kind: 'edit', from: 'edit' }));
      setTool('looks');
      setSheet('panel');
    };
    window.addEventListener('popstate', back);
    // The address can change between the first drawing and this, with nobody listening yet.
    back();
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
  useEffect(() => { if (place !== 'editor') setIsPlaying(false); }, [place, setIsPlaying]);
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

  // They are about that moment, so they go once something else happens.
  useEffect(() => setNote((now) => (now === NOT_PICKED || now === ONLY_PART ? '' : now)), [picked, place, state]);
  const removePicked = () => {
    if (!picked) { setNote(NOT_PICKED); return; }
    const { id, kind } = picked;
    if (kind === 'clip' && state.segments.length < 2) { setNote(ONLY_PART); return; }
    setNote('');
    setPicked(null);
    if (kind === 'effect') change('Effect removed', followFreezes(state, { ...state, effects: state.effects.filter((e) => e.id !== id) }));
    if (kind === 'caption') change('Caption removed', { ...state, captions: { ...state.captions, lines: state.captions.lines.filter((l) => l.id !== id) } });
    if (kind === 'sticker') change('Sticker removed', { ...state, stickers: state.stickers.filter((s) => s.id !== id) });
    if (kind === 'clip') {
      const span = segmentOutputSpans(state)[state.segments.findIndex((s) => s.id === id)];
      if (span) change('Part removed', cutOutputRange(state, span.start, span.end));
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
  /** Goes up when the edit on screen gets its switches without changing. */
  const [owned, setOwned] = useState(0);
  const recipe = useMemo(() => recipes.current.all.get(plain(state)), [state, sourceFile, ed.savedWith, owned]); // eslint-disable-line react-hooks/exhaustive-deps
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
  /** The same, for a step nobody asked for. Skip pressed while it was being worked out stands. */
  const settle = (next: Partial<Step>) => setStep((was) => (was === step ? { ...mine, ...next } : was));
  // A clip brought in with others is stored before anyone opens it, and its parts have names of their own.
  // Clips kept before 60 a second was the start say 30, which nobody chose.
  const freshly = fresh.current && { ...fresh.current.state, fps: state.fps };
  const asOpened = Boolean(freshly) && (edited === outcome(freshly!) || plain(state) === plain(freshly!));
  const untouched = asOpened && !steps.past.length && !steps.future.length;
  // Decided once for each clip, when its sound has been heard and any saved edit has been answered for.
  const deciding = mine.kind === 'new' && Boolean(sourceFile) && !ed.restoreOffer && prefs.first === 'three' && !needsCamera(prefs);
  useEffect(() => {
    // A version picked before opens as it was left. Its other versions are made once its sound has been heard.
    if (mine.kind === 'new' && recipe && !ed.restoreOffer) { settle({ kind: 'picked' }); return; }
    if (mine.kind === 'picked' && !mine.offers.length && heard) { settle({ offers: offersFrom(fresh.current!.state, fresh.current!.wall) }); return; }
    if (mine.kind !== 'new' || !heard || ed.restoreOffer) return;
    const offers = deciding && untouched ? offersFrom(fresh.current!.state, fresh.current!.wall) : [];
    settle(offers.length > 1 ? { kind: 'pick', offers } : { kind: 'edit' });
  }); // It settles after one pass: the step is no longer new.
  /** Captions made for the clip as it opened, so every new set of versions has them too. */
  const spoken = useRef<{ file: File; lines: CaptionLine[] } | null>(null);
  const view = !sourceFile ? 'edit'
    : mine.kind === 'new' ? (recipe && !ed.restoreOffer ? 'picked' : deciding && (!heard || untouched) ? 'wait' : 'edit')
      // Undo can go back past the pick: to the versions, or to the edit that was there before.
      : mine.kind === 'picked' && !recipe ? (asOpened && mine.offers.length > 1 ? 'pick' : 'edit') : mine.kind;
  // Undo can lead back to the versions while the picked one is playing.
  useEffect(() => { if (view === 'pick') setIsPlaying(false); }, [view, setIsPlaying]);
  const finishing = where.finish && place === 'editor' && view === 'edit';
  // The button that moved here is gone, so the keyboard starts again from the top of the new place.
  const lost = `${place} ${view} ${finishing} ${Boolean(ed.restoreOffer)} ${Boolean(ed.question)} ${Boolean(ed.fontNews.problem)} ${ed.saveFailed} ${ed.lostStickers.length} ${ed.slowFile} ${ed.exportModalOpen}`;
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
  const [site, setSite] = useState<SiteId>('tiktok');
  const fromSimple = useRef(false);
  const toFinish = () => {
    if (!finishing) fromSimple.current = place === 'editor' && view === 'picked';
    setPicked(null);
    setStep({ ...mine, kind: 'edit', from: 'edit' });
    go('finish');
  };
  const closeFinish = () => {
    go('editor');
    // Opened from the simple view, it closes back to it.
    if (fromSimple.current) { backToSimple(); return; }
    // Back to the button that opened it. A phone has its own, at the top.
    requestAnimationFrame(() => requestAnimationFrame(() => Array.from(document.querySelectorAll<HTMLElement>('.te > .pri, .eb .b-end > button')).find((b) => b.checkVisibility())?.focus()));
  };
  // Picking something is going back to editing it: what it can do takes the same column.
  useEffect(() => { if (picked && finishing) go('editor'); }, [picked, finishing, go]);
  /** Without room for both, a tool takes the place of Finish. */
  const overIt = useRef(finishing);
  overIt.current = finishing;
  // The same function throughout: the editor shuts a sheet when this changes while the camera is being placed.
  const showSheet = useCallback((next: 'panel' | 'right' | null) => {
    if (next && overIt.current && !window.matchMedia('(min-width: 1001px)').matches) go('editor');
    setSheet(next);
  }, [go]);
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
  // A change made by hand has no switch of its own. The simple view shows the edit as it is now, with the switches that still fit it.
  const simply = !recipe && !asOpened ? [...recipes.current.all.values()].pop() : undefined;
  const backToSimple = () => {
    if (!recipe && simply) {
      remember(state, ownRecipe(state, { ...simply.clip, wall: ed.wall, silences: ed.silencesNow() }));
      setOwned((n) => n + 1);
    }
    toStep({ kind: 'picked' });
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
    // Those made for an edit changed by hand are timed on that edit, so the other versions can't have them.
    const cuts = (of: Clip['base']) => JSON.stringify(of.segments, (key, value) => (key === 'id' ? undefined : value));
    if (!fresh.current || cuts(clip.base) === cuts(fresh.current.state)) {
      spoken.current = { file: sourceFile, lines };
      const base = { ...clip.base, captions: { ...clip.base.captions, lines } };
      toStep({ offers: makeTakes({ ...clip, base }) });
    }
    if (recipe && cuts(recipe.clip.base) === cuts(clip.base)) {
      const next = withLines(recipe, lines);
      const { state: result } = cook(next);
      remember(result, next);
      change('Captions added', result);
    } else if (recipe || view === 'edit') {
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

  /* ---------- Many clips ---------- */

  const toWall = useCallback(() => go('clips'), [go]);
  const wall = useWall({ ed, rows, refresh, change, examples: examples ?? NO_EXAMPLES, onWall: toWall });
  const { bring, fixing, setFixing } = wall;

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
    void pickVideos().then((got) => { if (got) some.current(got); });
  }, [chooseFile]);
  /** One opens. More than one go on the wall. */
  const some = useRef<(got: readonly Picked[]) => void>(() => {});
  some.current = (got) => { if (got.length === 1) take(got[0].file, got[0].handle); else if (got.length) bring(got); };
  const kept = useRef<{ file: File | null; name: string }>({ file: null, name: '' });
  useEffect(() => {
    // A video that couldn't be read is closed again. The way to another one is on the first page.
    if (!sourceFile) { if (had.current) go('clips'); had.current = false; kept.current = { file: null, name: '' }; return; }
    had.current = true;
    // It took the last clip's place at once. What was done to that one is safe, and this says where.
    if (kept.current.file && kept.current.file !== sourceFile && kept.current.name) setNote(`Your edit of “${kept.current.name}” is kept under Clips.`);
    setPicked(null);
    setMade(null);
    setTool(linked.current ? 'looks' : 'layout');
    go('editor');
    if (!linked.current) return;
    // Someone who followed a link to a look sees it on their clip first.
    setStep({ file: sourceFile, kind: 'edit', offers: [], from: 'edit' });
    setSheet('panel');
  }, [sourceFile, go]);
  useEffect(() => {
    // On the way to the next clip there is nothing saved for a moment, and the last answer stands.
    if (!sourceFile || !ed.saveSession) return;
    linked.current = false;
    kept.current = { file: sourceFile, name: !ed.saveFailed && steps.past.length && !asOpened ? sourceFile.name.replace(/\.[^.]+$/, '') : '' };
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
      if (document.querySelector('dialog[open]')) return;
      const got = dropped(e.dataTransfer!);
      void got.read().then((all) => { if (got.folder) bring(all); else some.current(all); }).catch(() => setNote('That couldn’t be read. Try Open a clip instead.'));
    };
    const paste = (e: ClipboardEvent) => {
      const at = e.target as HTMLElement | null;
      if (at?.closest?.('input, textarea, [contenteditable], dialog') || document.querySelector('dialog[open]')) return;
      const all = Array.from(e.clipboardData?.files ?? []);
      if (!all.length) return;
      e.preventDefault();
      if (all.some((f) => f.type.startsWith('video/'))) some.current(all.map((file) => ({ file })));
      else setNote('Paste video files, or use Open a clip.');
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
  }, [bring]);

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
  // Asking for the video is asking for the file, so it goes to the downloads as soon as it is made.
  const handed = useRef<Blob | null>(null);
  const { handleDownload } = ed;
  useEffect(() => {
    const last = Object.entries(exportResults).pop();
    if (!last || !sourceFile) return;
    const [name, { blob: video, durationUs }] = last;
    if (handed.current === video) return;
    handed.current = video;
    setMade({ file: sourceFile, from: outcome(stateRef.current), print: printOf(stateRef.current), video, name, saved: false, durationUs });
    expectVideo(name);
    handleDownload(name);
  }, [exportResults, handleDownload, sourceFile, stateRef]);
  useEffect(() => { setMade((m) => (m && !m.saved && downloadedAt[m.name] ? { ...m, saved: true } : m)); }, [downloadedAt]);
  // The wall knows this version has its file.
  const madeKey = ed.saveSession?.key;
  useEffect(() => {
    if (made?.saved && madeKey && made.file === sourceFile) void madeOnShelf(madeKey, { print: made.print, name: made.name, at: Date.now() }).then(refresh);
  }, [made, madeKey, sourceFile, refresh]);
  const download = () => {
    if (!made) return;
    expectVideo(made.name);
    downloadBlob(made.video, made.name);
    setMade({ ...made, saved: true });
  };
  const now = useMemo(() => (made ? outcome(state) : ''), [made, state]);
  const exported = Boolean(made && made.file === sourceFile && made.from === now);
  const saved = exported && Boolean(made?.saved);
  const durationUs = exported ? made?.durationUs : undefined;

  const { draft, save: savePost } = usePostDraft(sourceFile, ed.saveSession?.key, setNote);
  const auto = useMemo(() => writePost(sourceFile?.name ?? '', state.captions.lines.map((l) => l.text), state.hookHeadline), [sourceFile, state.captions.lines, state.hookHeadline]);
  const post = draft ?? auto;

  /* ---------- A picture for the Clips page ---------- */

  const key = ed.saveSession?.key;
  /** What was heard in it, once it has been listened to. */
  const facts = ed.silencesReady ? { silences: ed.silences, hasSound: Boolean(ed.sourceAudio) } : null;
  const heardNow = useRef(facts);
  heardNow.current = facts;
  const { videoEl, previewCanvasRef } = ed;
  useEffect(() => {
    if (!key || !sourceFile) return;
    const timer = window.setTimeout(() => {
      void Promise.all([still(videoEl, 720), still(previewCanvasRef.current, 480)]).then(([wide, tall]) => putOnShelf(key, {
        ...(heardNow.current ? { facts: heardNow.current } : {}), ...(wide ? { wide } : {}), ...(tall ? { tall } : {}), ...(handles.current.has(sourceFile) ? { handle: handles.current.get(sourceFile) } : {}), origin: originOf(sourceFile),
      })).then(() => { if (placeRef.current === 'clips') refresh(); });
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [key, sourceFile, state, facts === null, videoEl, previewCanvasRef, refresh]);

  /* ---------- Keys ---------- */

  const viewRef = useRef<string>(view);
  viewRef.current = view;
  const act = useRef({ split: ed.handleSplit, remove: () => {}, step: (_: number) => {} });
  act.current = {
    split: ed.handleSplit,
    remove: removePicked,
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
        { id: 'save', name: 'Save the video', kind: 'Do', icon: 'down', words: 'export mp4 download render make finish', run: () => finish() },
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
        { id: 'subs', name: 'Use a subtitle file', kind: 'Do', icon: 'cap', words: 'srt vtt captions import subtitles', run: () => openTool('captions') },
      ] as Command[] : []),
      ...(ready && ed.history.past.length ? [{ id: 'undo', name: 'Undo', kind: 'Do', icon: 'undo', keys: SHORTCUTS.undo, run: ed.undo } as Command] : []),
      ...(ready && ed.history.future.length ? [{ id: 'redo', name: 'Redo', kind: 'Do', icon: 'redo', keys: SHORTCUTS.redo, run: ed.redo } as Command] : []),
      { id: 'go-clips', name: 'Clips', kind: 'Go to', icon: 'grid', words: 'home all library', run: () => go('clips') },
      ...(ready ? [{ id: 'go-finish', name: 'Finish', kind: 'Go to', icon: 'send', words: 'check save export mp4 download problems post tiktok instagram reels youtube shorts facebook title caption hashtags schedule upload', run: toFinish } as Command] : []),
      { id: 'help', name: 'Help', kind: 'Opens a new tab', icon: 'chat', words: 'guide how to support contact problem question tutorial', run: () => { window.open(HELP_PAGE, '_blank', 'noopener'); } },
      { id: 'go-things', name: 'Where your things are', kind: 'Go to', icon: 'folder', words: 'storage space used size backup copy export import edits restore delete privacy speech model accounts sites connected', run: () => go('things') },
      ...(ready ? TOOLS.map(([id, name, icon]): Command => ({ id: `tool-${id}`, name, kind: 'Tool', icon, words: id === 'captions' ? 'add text subtitles' : id === 'looks' ? 'templates theme style' : id === 'color' ? 'brightness brighter darker' : '', run: () => openTool(id) })) : []),
      ...settingRows().map(([name, icon, words, at]): Command => ({ id: `set-${at}`, name, kind: 'Setting', icon, words: `settings ${words}`, run: () => requestAnimationFrame(() => setSetting(at)) })),
      ...(ready ? [{ id: 'remix', name: 'Try other versions', kind: 'Do', icon: 'wand', words: 'remix ideas', run: () => ed.openProposal('remix') } as Command] : []),
      ...(rows ?? []).filter((r) => !sourceFile || r.key !== key).map((r): Command => ({ id: `clip-${r.key}`, name: r.name.replace(/\.[^.]+$/, ''), kind: 'Clip', icon: 'folder', words: 'saved edit open', run: () => { go('clips'); setWanted(r.key); } })),
      ...(ready ? FX.map((s): Command => ({ id: `fx-${s.id}`, name: s.name, kind: 'Effect', icon: 'zap', words: `${s.group} ${s.blurb}`, run: () => {
        const added = addFx(state, s, ed.playhead.get());
        if (added.error) { ed.setErrorBanner(added.error); return; }
        change(`${s.name} added`, added.state);
        toEditor();
      } })) : []),
      ...(ready ? LOOK_ROWS.map(([lookId, name]): Command => ({ id: `color-${lookId}`, name, kind: 'Color', icon: 'color', words: 'color look filter', run: () => { change(lookId === 'none' ? 'Color look removed' : `${name} color`, { ...state, colorLook: lookId }); openTool('color'); } })) : []),
      ...(ready ? collection.map((c): Command => ({ id: `look-${c.id}`, name: c.recipe.name, kind: 'Look', icon: 'looks', words: `${c.group} ${c.description}`, run: () => {
        // Its cuts take footage out, so what goes is shown before anything is picked.
        if (c.recipe.shots.length) { setLook(c.id); openTool('looks'); return; }
        const v = templateVariant(state, withPlaced(c.recipe, placedBoxes(state, ed.wall)));
        if (v.disabled) { ed.setErrorBanner(v.disabled); return; }
        change(`${c.recipe.name} look`, v.state);
        toEditor();
      } })) : []),
    ];
  }, [finding, sourceFile, state, change, go, toEditor, open, rows, prefs.shape, ed.isPlaying]); // eslint-disable-line react-hooks/exhaustive-deps

  const make = () => ed.makeFromReview(isCaptioned(state), prefs.quality === 'smaller');
  const save = () => (exported ? download() : make());
  const job = ed.exportJobs[0] ?? null;
  // Nothing to fix means nothing to stop for: the check shows behind the video being made.
  const spoiled = () => runChecks({ state, silences: ed.silences, missing: ed.missingBoxes, size: ed.sourceSize, hasSound: Boolean(ed.sourceAudio), blocked: ed.cannotMake || null, font: ed.fontNews.problem, stickers: ed.lostStickers.map((s) => s.name) }).some((r) => r.as === 'warn');
  const finish = () => {
    toFinish();
    if (!exported && !spoiled() && ed.timelineReady()) make();
  };
  const toPost = () => {
    toFinish();
    focusSoon('#post-head');
    // The focus alone can leave its fields under the foot of the panel.
    requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById('post-head')?.scrollIntoView({ block: 'start' })));
  };
  const escape = useRef(() => {});
  escape.current = () => { if (finishing) closeFinish(); else if (place === 'editor' && sheet && window.innerWidth <= 720) setSheet(null); };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      if ((e.target as HTMLElement | null)?.closest?.('input:not([type=range], [type=checkbox]), textarea, select, [contenteditable]')) return;
      escape.current();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, []);
  const say = useCallback((words: string) => {
    setPicked(null);
    toEditor();
    // On a phone the answer is on the fixes sheet.
    setSheet('right');
    setRequest((was) => ({ n: (was?.n ?? 0) + 1, words }));
  }, [toEditor]);
  /** Goes to where a check can be put right, with the piece it is about picked. */
  const editWith = (what: Tool | 'trim' | 'boxes', line?: string) => {
    const caption = line ? state.captions.lines.find((l) => l.id === line) : undefined;
    const at = caption ?? (line ? state.effects.find((e) => e.id === line) : undefined);
    if (at) { setPicked({ kind: caption ? 'caption' : 'effect', id: at.id }); ed.handleSeek(at.start); toEditor(); setSheet('right'); }
    else if (what === 'trim') { toEditor(); setSheet('right'); } else if (what === 'boxes') { toEditor(); focusSoon('.orig .qe-crop-box'); } else { openTool(what); focusSoon('.ed > .panel'); }
  };
  // Sent here from the review: once that clip is open, straight to the thing to fix.
  const fixHere = Boolean(fixing && sourceFile && fixing.key === key && !ed.restoreOffer && ed.timelineReady());
  useEffect(() => {
    if (!fixHere || !fixing) return;
    const { id, line } = fixing.fix;
    const to: Partial<Record<FixId, Tool | 'trim' | 'boxes'>> = { boxes: 'boxes', lines: 'captions', trim: 'trim', music: 'sound' };
    setFixing(null);
    editWith(to[id] ?? 'layout', line);
  }, [fixHere]); // eslint-disable-line react-hooks/exhaustive-deps
  const reset = () => {
    const start = fresh.current?.state;
    if (!start || asOpened) return null;
    change('Back to how it started', start);
    return start;
  };
  const { promptBase, question } = ed;
  const name = sourceFile?.name.replace(/\.[^.]+$/, '') ?? '';
  const editing = place === 'editor' && view === 'edit';
  const toClips = () => { ed.setApplied(null); go('clips'); };
  const pressFinish = () => (finishing ? closeFinish() : toFinish());
  const named = where.place === 'editor' && place === 'clips' && linked.current && look ? lookNamed(look) : null;
  const manyClips = wall.bulk || (rows?.length ?? 0) >= 3;
  return (
    <>
      <div className="su" data-place={place}>
        {prefs.look === 'glass' ? <Glow videoEl={ed.videoEl} sourceUrl={ed.sourceUrl} playhead={ed.playhead} still={rows?.find((r) => r.wide)?.wide ?? example?.still} /> : null}
        <button type="button" className="skip" onClick={() => main.current?.focus()}>Skip to the page</button>
        <header className="top" data-ed={editing ? '' : undefined}>
          <button type="button" className="brand" aria-label="Tiltup, all clips" aria-current={place === 'clips' ? 'page' : undefined} onClick={toClips}><TiltupMark size={26} /><b>Tiltup</b></button>
          <span className="tname grow" title={sourceFile?.name}>{place === 'clips' ? '' : name}</span>
          <button type="button" className="find" aria-label="Search or do anything" aria-keyshortcuts="Control+K Meta+K" onClick={() => setFinding(true)}><SuIcon name="search" size={17} /><span>Search or do anything</span><kbd>{SHORTCUTS.search}</kbd></button>
          <button type="button" className="su-ib gear" aria-label="Settings" title="Settings" onClick={() => setSetting('')}><SuIcon name="gear" size={19} /></button>
          {place !== 'clips' && going(wall.saving.jobs) ? <button type="button" className="su-tb saving" onClick={toWall}><SuIcon name="down" size={16} />{jobWords(wall.saving.jobs)}</button> : null}
          {accountsBuilt ? <AccountButton onOpen={() => setAccount(true)} /> : null}
          {/* Always here. It is the main button only where the page has no other. */}
          <button type="button" className={place === 'clips' && manyClips ? 'pri t-open' : 'sec t-open'} onClick={open}><SuIcon name="plus" size={17} />Open a clip</button>
          {editing ? <EditorTop ed={ed} onClips={toClips} onFind={() => setFinding(true)} onFinish={pressFinish} finishing={finishing} /> : null}
        </header>

        <div className="notes">
          {wall.review && place !== 'clips' ? <div role="group" aria-label="Review"><span className="grow">You’re looking at clip {Math.min(wall.review.at + 1, wall.review.keys.length)} of {wall.review.keys.length}.</span><button type="button" className="sec sm" onClick={toWall}>Back to the review</button></div> : null}
          {ed.cannotMake || ed.startWarning ? <p role="status">{ed.cannotMake || ed.startWarning}</p> : null}
          <p role="status">{moving !== null ? (moving === 100 ? 'Preparing your preview…' : `Opening your saved clip from Momentsnip… ${moving}%`) : ed.checking ? 'Checking the video…' : ''}</p>
          <p role="status">{note}</p>
          <EngineNotices sound={ed.sourceSound} saveTrouble={ed.saveTrouble} onSave={ed.keepThisEdit} newerEdit={ed.newerEdit} font={ed.fontNews.problem} onFont={ed.retryFonts}
            slow={ed.slowFile} onStay={ed.stopChoice} stickers={ed.lostStickers} onSticker={ed.handleAddStickerFile} onDropSticker={ed.removeSticker} />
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

        <input ref={ed.fileInputRef} type="file" accept="video/*" multiple hidden aria-label="Choose a video" onChange={(e) => {
          const files = [...(e.target.files ?? [])];
          e.target.value = '';
          some.current(files.map((file) => ({ file })));
        }} />
        {sourceFile ? (
          <SourceVideo ref={ed.attachVideo} src={ed.sourceUrl ?? undefined}
            onLoadedMetadata={ed.handleLoadedMetadata} onError={ed.handleVideoError} onLoadedData={ed.handleVideoFrame} onSeeked={ed.handleVideoFrame} />
        ) : null}

        <main ref={main} tabIndex={-1}><Dropping.Provider value={dropping}>
          {/* The editor stays in place behind the others: its picture is the one they all show. */}
          <EditorPlace ed={ed} on={editing} again={recipe || simply ? { label: 'Back to the simple view', run: backToSimple } : { label: 'See the versions', run: pickAgain }} change={change} loudest={loudest} tool={tool} setTool={setTool} sheet={sheet} setSheet={showSheet}
            picked={there ? picked : null} setPicked={setPicked} onRemovePicked={removePicked} look={look} setLook={setLook} onClips={toClips} onFinish={pressFinish} asked={request} ways={{ captions: makeCaptions, post: toPost, save, reset }}
            feed={{ app: FEED[site], title: post.title }} finishing={finishing ? (
              <FinishPanel key={key} ed={ed} change={change} smaller={prefs.quality === 'smaller'} post={post} setPost={savePost} rewrite={draft ? () => savePost(null) : null} site={site} setSite={setSite}
                durationUs={durationUs} exported={exported} saved={saved} file={made?.video ?? null} onDownload={download} onCaptions={makeCaptions} onNext={open} onClose={closeFinish} editWith={editWith} />
            ) : null} />
          {place === 'editor' && view === 'wait' ? <TakesWait onSkip={toEditor} ed={ed} /> : null}
          {place === 'editor' && view === 'pick' ? (
            <TakesPick key={edited} ed={ed} offers={mine.offers} start={moment} undone={mine.kind === 'picked'}
              back={mine.from === 'picked' && recipe ? { label: 'Back to your video', short: 'Back', returns: true, edited: recipe.take.id === 'own', run: () => toStep({ kind: 'picked' }) }
                : mine.from === 'edit' && !asOpened ? { label: 'Back to the editor', short: 'Back', returns: true, edited: true, run: toEditor } : { label: 'Skip and edit it myself', short: 'Skip', returns: false, edited: false, run: toEditor }}
              onCaptions={makeCaptions} onPick={pickOne}
              onFrame={(gameRect) => {
                const { clip } = mine.offers[0].recipe;
                toStep({ offers: makeTakes({ ...clip, base: { ...clip.base, gameRect } }) });
              }} />
          ) : null}
          {place === 'editor' && view === 'picked' && recipe ? (
            <TakesResult ed={ed} recipe={recipe} moment={moment} landing={landing} onRecipe={applyRecipe} exported={exported} saved={saved}
              onDownload={download} onMake={() => (spoiled() ? toFinish() : make())} onPost={toPost} onAgain={pickAgain} onCaptions={makeCaptions} onEditor={(at) => { ed.setApplied(null); if (at) openTool(at); else toEditor(); }} />
          ) : null}
          {place === 'clips' ? <Clips ed={ed} wall={wall} named={named} readable={rows !== null} ready={looked} refresh={refresh} examples={examples} wanted={wanted} onWanted={taken} onOpen={open} onResume={take} onContinue={() => go('editor')} onThings={() => go('things')} setNote={setNote} /> : null}
          {place === 'things' ? <Things rows={rows} examples={examples} onSettings={() => setSetting('keep')} onClips={(missing) => { wall.setBulk(true); wall.setFilter(missing ? 'missing' : 'all'); wall.setQuery(''); go('clips'); }} clip={Boolean(sourceFile)} onPost={() => (sourceFile ? toPost() : go('clips'))} onAccount={() => setAccount(true)} refresh={refresh} setNote={setNote} /> : null}
        </Dropping.Provider></main>
        {dropping ? <div className="dropping" aria-hidden="true">Drop one to open it, or a lot at once</div> : null}
        {accountsBuilt && news && !account ? (
          <div className="toast acct-toast"><span role={news.bad ? 'alert' : 'status'}>{news.text}</span><button type="button" onClick={clearNews}>OK</button></div>
        ) : ed.applied && ed.applied.past === ed.history.past && place !== 'clips' && (place !== 'editor' || view === 'edit') ? (
          <div className="toast"><span role="status">{ed.applied.text}</span><button type="button" onClick={ed.undo}>Undo</button></div>
        ) : null}
        <Settings at={setting} ed={ed} rows={rows} still={example?.still} onClose={() => setSetting(null)} onThings={() => go('things')} onAccount={() => setAccount(true)} refresh={refresh} />
        {accountsBuilt ? <AccountSheet open={account} onClose={() => { setAccount(false); clearNews(); }} onEdits={() => { setSetting(null); go('clips'); }} onPost={() => { setSetting(null); if (sourceFile) toPost(); else go('clips'); }} /> : null}
        <Finish
          open={ed.exportModalOpen} job={job} fps={state.fps} picture={getOutputDimensions(state.aspect)} thumb={ed.exportThumbs[job?.fileName ?? ''] ?? null} progress={ed.exportProgress}
          result={ed.exportResults[job?.fileName ?? ''] ?? null} error={ed.exportError} cancelled={ed.exportCancelled} hasCam={ed.exportHasCam}
          onCancel={ed.cancelExport} onClose={ed.closeReceipt} onDownload={() => { if (job) { expectVideo(job.fileName); handleDownload(job.fileName); } }} onSaveEmote={ed.handleSaveEmote} onNext={ed.nextClip}
          onAgain={() => { ed.closeReceipt(); make(); }} onPost={() => { ed.closeReceipt(); toPost(); }}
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
