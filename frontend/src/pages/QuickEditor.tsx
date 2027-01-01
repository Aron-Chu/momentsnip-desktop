import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { inDesktop, NO_PICTURE, WHO } from '../features/quickEditor/here';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, SetStateAction } from 'react';
import '@fontsource-variable/archivo/wdth.css';
import '../features/quickEditor/captionFonts.css';
import { runBrowserAutoCaptions } from '../features/quickEditor/autoCaptions';
import { CANNOT_MAKE_MP4, canMakeMp4 } from '../features/quickEditor/browserSupport';
import { pictured, SourceVideo } from '../features/quickEditor/SourceVideo';
import type { AutoCaptionStatus } from '../features/quickEditor/autoCaptions';
import {
  mixedAudioFormat,
  computeWaveformBars,
  detectAudioSilences,
  renderMixedAudioBuffer,
} from '../features/quickEditor/audioEngine';
import { browserAudioDeps, readSourceAudio, soundOf, sourceAudioProblem } from '../features/quickEditor/sourceAudio';
import type { SourceAudio } from '../features/quickEditor/sourceAudio';
import { damagedPreviewCopy, findMissingFootage } from '../features/quickEditor/footage';
import { measureVideoEnd, measureVideoRate, startingFps } from '../features/quickEditor/sourceDuration';
import ConfirmDialog from '../features/quickEditor/ConfirmDialog';
import EngineNotices from '../features/quickEditor/EngineNotices';
import { questionCopy } from '../features/quickEditor/engineQuestions';
import type { EngineQuestion } from '../features/quickEditor/engineQuestions';
import { detectBeats, relativeSilenceThresholdDb } from '../features/quickEditor/audioDsp';
import { forgetLostFonts, loadCanvasFont, loadCaptionFonts, renderCamEmote, renderCompositeFrame } from '../features/quickEditor/canvasRenderer';
import type { FontNews } from '../features/quickEditor/canvasRenderer';
import RemixDialog from '../features/quickEditor/RemixDialog';
import PromptEdit from '../features/quickEditor/PromptEdit';
import { aacRate, CANNOT_ENCODE_SOUND, CANNOT_SAVE_SOUND, exportEditedMp4, exportProblem } from '../features/quickEditor/exporter';
import type { ExportMp4Result, ExportProgress } from '../features/quickEditor/exporter';
import {
  type CaptionLine,
  addEffectSafe,
  addHookTeaser,
  applyVibeBundle,
  channelPresetsStorage,
  clamp,
  createHistory,
  createInitialEditorState,
  cutOutputRange,
  segmentOutputSpans,
  findLoudestWindow,
  getOutputDimensions,
  isStackedLayout,
  HOOK_SECONDS,
  keptSourceRanges,
  nextEditorId,
  outputTimeToSourceTime,
  padSilences,
  pushHistoryState,
  redoHistory,
  removeHookTeaser,
  reserveEditorIds,
  segmentSpeedAt,
  serializeSrt,
  serializeVtt,
  followFreezes,
  retimeSegments,
  splitSegmentAt,
  totalOutputDuration,
  undoHistory,
} from '../features/quickEditor/model';
import type {
  ChannelLayoutPreset,
  EffectTarget,
  NormalizedRect,
  OutputAspect,
  PadKind,
  QuickEditorState,
  SilenceRegion,
  UndoRedoHistory,
  VibeBundleId,
} from '../features/quickEditor/model';
import {
  cutQuietGaps,
  deadAirLeft,
  hitPad,
  moveStickerClear,
  outputBeats,
  removePadHit,
  safeZoneIssue,
  snapToBeat,
  sparksOf,
  trimKeptFootage,
  zapNeedsConfirm,
} from '../features/quickEditor/deck';
import type { ZapPair } from '../features/quickEditor/deck';
import { createPlayheadStore } from '../features/quickEditor/playhead';
import { createSampleClipFile, isSampleFile } from '../features/quickEditor/sampleClip';
import { framingStart, seedSampleEdit } from '../features/quickEditor/sampleEdit';
import { readSticker, stickerPicture } from '../features/quickEditor/stickerFile';
import { readSubtitles, subtitlesAdded } from '../features/quickEditor/subtitleFile';
import { openSpeaker, restSpeaker } from '../features/quickEditor/speaker';
import { resetFraming, typedSeconds, withGamePan } from '../features/quickEditor/stageFrame';
import { demoFraming } from '../beta/demoFraming';
import StageSource, { StageCropPanel } from '../features/quickEditor/StageSource';
import StageInspector, { TABBED } from '../features/quickEditor/StageInspector';
import StageTimeline from '../features/quickEditor/StageTimeline';
import StageReview from '../features/quickEditor/StageReview';
import { showTiltupTab } from '../features/quickEditor/tiltupTab';
import { withViewTransition } from '../features/quickEditor/viewTransition';
import BeatDeck from '../features/quickEditor/BeatDeck';
import Dropzone from '../features/quickEditor/Dropzone';
import EditorTimeline from '../features/quickEditor/EditorTimeline';
import type { StateUpdater } from '../features/quickEditor/EditorTimeline';
import EditorTopBar from '../features/quickEditor/EditorTopBar';
import '../features/quickEditor/editorBar.css';
import '../features/quickEditor/editorMotion.css';
import type { DeckMode } from '../features/quickEditor/EditorTopBar';
import { prefersReducedMotion } from '../features/quickEditor/motion';
import { useScrollFade } from '../features/quickEditor/scrollFade';
import ExportReceipt from '../features/quickEditor/ExportReceipt';
import { showKeyHints, singleKeysOn } from '../features/quickEditor/singleKeys';
import DragLine from '../features/quickEditor/DragLine';
import { cancelQueue, createExportQueue, jobState, nextJob, setJobStatus } from '../features/quickEditor/exportQueue';
import type { ExportJob } from '../features/quickEditor/exportQueue';
import {
  FORMATS,
  applyFormat,
  carryLook,
  clipName,
  createWallState,
  focusCard,
  formatOfState,
  boxesToPlace,
  confirmBoxes,
  syncWallToState,
} from '../features/quickEditor/formats';
import type { FormatId, WallState } from '../features/quickEditor/formats';
import { clearSavedEdits, type EditSession, type SaveTrouble, editKey, editStore, holdsUnreadableEdit, idsOf, leaveProject, recoverSteps, requestedEdit, restoreSavedEdit, toSavedEdit } from '../features/quickEditor/editStore';
import FormatWall from '../features/quickEditor/FormatWall';
import Loadout from '../features/quickEditor/Loadout';
import PreviewStage from '../features/quickEditor/PreviewStage';
import RememberStreamer from '../features/quickEditor/RememberStreamer';
import SavedEditPrompt from '../features/quickEditor/SavedEditPrompt';
import type { StageMode } from '../features/quickEditor/PreviewStage';
import { DeckIcon, Segmented, SwitchRow } from '../features/quickEditor/ui';
import SourceCropStage from '../features/quickEditor/SourceCropStage';
import type { CropRole } from '../features/quickEditor/SourceCropStage';
import {
  AudioPanel,
  CaptionsPanel,
  EffectsPanel,
  LayoutPanel,
} from '../features/quickEditor/InspectorPanels';
import type { EffectKind } from '../features/quickEditor/InspectorPanels';
import '../features/quickEditor/quickEditor.css';
import '../features/quickEditor/stage.css';
import { WorkspaceControls, useWorkspace } from '../features/quickEditor/WorkspaceControls';
import '../features/quickEditor/workspace.css';
import '../features/quickEditor/proLayout.css';

type ClipSave = EditSession & { loadId: number };
type InspectorTab = 'layout' | 'captions' | 'effects' | 'audio';

const INSPECTOR_TABS: Array<[InspectorTab, string]> = [
  ['layout', 'Layout'],
  ['captions', 'Captions'],
  ['effects', 'Effects'],
  ['audio', 'Audio'],
];

const EFFECT_PRESETS: Record<EffectKind, { duration: number; intensity: number }> = {
  zoom_punch: { duration: 0.45, intensity: 1.25 },
  freeze_frame: { duration: 1.1, intensity: 1 },
  shake: { duration: 0.35, intensity: 0.75 },
  flash: { duration: 0.14, intensity: 0.7 },
  callout: { duration: 1.4, intensity: 1 },
};

export const ASPECTS: ReadonlyArray<{ value: OutputAspect; label: string }> = [
  { value: '9:16', label: '9:16' },
  { value: '1:1', label: '1:1' },
  { value: '16:9', label: '16:9' },
];

export const RATES: ReadonlyArray<{ value: 30 | 60; label: string }> = [
  { value: 30, label: '30 fps' },
  { value: 60, label: '60 fps' },
];

const PAD_KEYS: Record<string, PadKind> = { '1': 'zoom', '2': 'freeze', '3': 'boom', '4': 'split', b: 'split', '5': 'speed' };

/** A run of changes to one control within this long becomes one undo step. */
const TWEAK_WINDOW_MS = 1000;
const WAVEFORM_BARS = 240;
/** How long a tapped pad stays lit. */
const PAD_FLASH_MS = 180;

const CLIP_STOPPED = 'This clip stopped loading. Trying it again. If you moved or deleted the file, open it again.';

/** Safari asks before it downloads, and only fetches the file once that's answered. */
const DOWNLOAD_WAIT_MS = 5 * 60_000;

export function downloadBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), DOWNLOAD_WAIT_MS);
}

export function baseName(file: File | null): string {
  return clipName(file?.name ?? 'clip');
}

/** Holds a region still while the clip is being checked: no focus, clicks or keys reach it. React 18 has no typed `inert`. */
export const heldWhile = (checking: boolean): object => (checking ? { inert: '' } : {});

/** The size the drag line sets on the card the edit shows, or null for a card with no cam size. */
function sizeKeyOf(state: QuickEditorState): 'camSplitRatio' | 'pipScale' | null {
  const id = formatOfState(state);
  const size = id ? FORMATS.find((f) => f.id === id)!.size : null;
  return size === 'split' ? 'camSplitRatio' : size === 'pip' ? 'pipScale' : null;
}

/** The cuts auto-captions are timed on: the segments and the freeze frames. */
function captionCutsKey(segments: QuickEditorState['segments'], effects: QuickEditorState['effects']): string {
  return JSON.stringify([segments, effects.filter((e) => e.type === 'freeze_frame')]);
}

type CaptionFor = { edit: QuickEditorState; done: (lines: CaptionLine[]) => void };

const CAPTION_TIMING_CHANGED: AutoCaptionStatus = {
  state: 'error',
  message: 'The clip’s timing changed while captions were being made, so none were added. Make captions again.',
};

/**
 * The whole editor without a screen: one source, its edit, playback, saving and export.
 * QuickEditor draws the hosted page on it and the Studio draws its own, so both edit and
 * export with the same code. Use it once per page.
 */
export function useQuickEditor(
  startWith?: (fresh: QuickEditorState) => { state: QuickEditorState; wall: WallState },
  /** What a page wants saved beside this edit, handed back as `savedWith` when the edit is opened again. */
  recipeFor?: () => unknown,
  /** Whether the page has caption fonts to pick from. */
  canPickFont = true,
) {
  const recipeRef = useRef(recipeFor);
  recipeRef.current = recipeFor;
  const [sourceFile, setSourceFile] = useState<File | null>(null);
  const [sourceUrl, setSourceUrl] = useState<string | null>(null);
  /** What reading the clip's sound found: null while it is read. Only 'sound' has samples to analyse. */
  const [sourceSound, setSourceSound] = useState<SourceAudio | null>(null);
  const sourceAudio = soundOf(sourceSound);
  // History keeps only the music settings, so the decoded beds are kept by their id for Undo to find.
  const [musicBuffers, setMusicBuffers] = useState<ReadonlyMap<string, AudioBuffer>>(() => new Map());
  const [history, drawHistory] = useState<UndoRedoHistory>(() => createHistory(createInitialEditorState(6)));
  /** The newest edit, whether or not it has been drawn: two changes in the same moment each build on the one before. */
  const historyRef = useRef(history);
  const setHistory = useCallback((next: SetStateAction<UndoRedoHistory>) => {
    historyRef.current = typeof next === 'function' ? next(historyRef.current) : next;
    drawHistory(historyRef.current);
  }, []);
  // The playhead changes every frame, so it lives outside React state.
  const [playhead] = useState(() => createPlayheadStore(0));

  const [isPlaying, setIsPlaying] = useState(false);
  const [activeTab, setActiveTab] = useState<InspectorTab>('layout');
  const view = useWorkspace();
  const { setInspector } = view;
  const [mode, setMode] = useState<StageMode>('preview');
  const [deckMode, setDeckMode] = useState<DeckMode>('simple');
  // P swaps the deck from the keyboard: the lanes appear without rising.
  const [deckByKey, setDeckByKey] = useState(false);
  /** The format wall: the picked card, each card's cam size, and whether a camera is marked. */
  const [wall, setWall] = useState<WallState>(() => createWallState(createInitialEditorState(6)));
  /** The beat pads and Vibe & finish stay folded away until the wall asks for them. */
  const [effectsOpen, setEffectsOpen] = useState(false);
  /** The creator has just turned the camera on and is dragging the cam box onto it. */
  /** The optional screen guide: rough bands where short-video apps put their buttons and text. */
  const [guide, setGuide] = useState(false);
  /** Review: the edit, large, before the MP4 is made. */
  const [reviewOpen, setReviewOpen] = useState(false);
  const [promptBase, setPromptBase] = useState<{ kind: 'prompt' | 'remix' | 'templates'; edit: QuickEditorState; url: string; wall: WallState; time: number } | null>(null);
  /** The opened video's own size in pixels, 0 until it has loaded. */
  const [sourceSize, setSourceSize] = useState({ w: 0, h: 0 });
  // How many frames a second the clip was recorded at, so nobody loses half of them without being told.
  const [sourceRate, setSourceRate] = useState<number | null>(null);
  const [isSample, setIsSample] = useState(false);
  const [zapSaved, setZapSaved] = useState<number | null>(null);
  /** The last silence cut, before and after, so the strip can close its gaps and Undo open them. */
  const [zapPair, setZapPair] = useState<ZapPair | null>(null);
  /** Zap's question before a large cut, for this edit and these gaps only. */
  const [zapAsk, setZapAsk] = useState<{
    state: QuickEditorState;
    silences: SilenceRegion[];
    cut: number;
    total: number;
  } | null>(null);
  const [padFlash, setPadFlash] = useState<PadKind | null>(null);
  const [deckNote, setDeckNote] = useState<string | null>(null);
  const [frameKey, setFrameKey] = useState(0);
  const [videoEl, setVideoEl] = useState<HTMLVideoElement | null>(null);
  const [sampleLoading, setSampleLoading] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  /** False once this browser has said it can't make an MP4: the page says so before any editing. */
  const [mp4Supported, setMp4Supported] = useState(true);
  /** False once this browser has said it can't put ordinary stereo sound in one. */
  const [soundSupported, setSoundSupported] = useState(true);

  /** The Pro fader's dead-air threshold in dB, or null for this clip's own (measured from its loudness). */
  const [silenceDb, setSilenceDb] = useState<number | null>(null);
  const [silencePadMs, setSilencePadMs] = useState(80);
  const [effectTarget, setEffectTarget] = useState<EffectTarget>('both');
  const [calloutLabel, setCalloutLabel] = useState('CLUTCH');
  const [presets, setPresets] = useState<ChannelLayoutPreset[]>(() => channelPresetsStorage.load());
  const [trimStartInput, setTrimStartInput] = useState('0');
  const [trimEndInput, setTrimEndInput] = useState('6');
  const [captionStatus, setCaptionStatus] = useState<AutoCaptionStatus>({ state: 'idle' });

  /** One job per file of the running or last export, in wall order. */
  const [exportJobs, setExportJobs] = useState<ExportJob[]>([]);
  const [exportProgress, setExportProgress] = useState<ExportProgress | null>(null);
  const [exportResults, setExportResults] = useState<Readonly<Record<string, ExportMp4Result>>>({});
  const [exportModalOpen, setExportModalOpen] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportCancelled, setExportCancelled] = useState(false);
  const [downloadedAt, setDownloadedAt] = useState<Readonly<Record<string, number>>>({});
  /** A still of each file's own format at the playhead, by file name, drawn when the export started. */
  const [exportThumbs, setExportThumbs] = useState<Readonly<Record<string, string>>>({});
  /** Whether the exported formats show a cam, read when the export started. */
  const [exportHasCam, setExportHasCam] = useState(false);

  /**
   * This clip's saved edit, offered in both views until the user picks it up or starts fresh.
   * Saving does not wait for the answer: a change made first is saved like any other, and the
   * offer stays up, still holding the earlier edit.
   */
  const [restoreOffer, setRestoreOffer] = useState<{
    session: ClipSave;
    state: QuickEditorState;
    wall: WallState;
    hadMusic: boolean;
    past: QuickEditorState[];
    saved: { file: File; recipe: unknown };
  } | null>(null);
  const [applied, setApplied] = useState<{ past: QuickEditorState[]; text: string } | null>(null);
  const [musicNotSaved, setMusicNotSaved] = useState(false);
  /** Where this clip's edit is saved. Null until its saved edit, if any, has been read. */
  const [saveSession, setSaveSession] = useState<ClipSave | null>(null);
  /** What was saved beside the edit that was opened again, for the page that saved it. */
  const [savedWith, setSavedWith] = useState<{ file: File; recipe: unknown } | null>(null);
  /** Why the last save was refused, and where it was going: the latest change is only in this tab. Null once one lands. */
  const [refused, showRefused] = useState<{ why: SaveTrouble; session: ClipSave | null } | null>(null);
  /** The same, for work that finishes later and can't wait for a redraw. */
  const refusedRef = useRef(refused);
  const setRefused = useCallback((next: typeof refused) => { refusedRef.current = next; showRefused(next); }, []);
  const saveTrouble = refused?.why ?? null;
  const saveFailed = saveTrouble !== null;
  const [newerEdit, setNewerEdit] = useState(false);
  /** A question waiting before something that can't be taken back. */
  const [question, setQuestion] = useState<EngineQuestion | null>(null);
  /** The load whose MP4s the creator chose to make without the sound that failed to read. Never stored. */
  const silentOkRef = useRef<number | null>(null);
  /**
   * The edit as loaded or picked up; an edit left as it was isn't saved again, so a clip that
   * is only opened never writes over the saved edit being offered.
   */
  const savedBaseRef = useRef<{ state: QuickEditorState; wall: WallState } | null>(null);
  /** Only the latest change needs a write while the previous one is committing. */
  const savingRef = useRef<ClipSave | null>(null);
  const savingDoneRef = useRef<Promise<unknown>>(Promise.resolve());
  const pendingSaveRef = useRef<{ session: ClipSave; state: QuickEditorState; wall: WallState } | null>(null);

  /** Only the latest save's answer counts: finding out why one was refused can outlast the next. */
  const reportRef = useRef(0);
  const reportedRef = useRef<Promise<unknown>>(Promise.resolve());
  const reportSave = useCallback((session: ClipSave, result: Promise<boolean>): Promise<SaveTrouble | null> => {
    const turn = ++reportRef.current;
    const report = (async () => {
      const why = await result ? null : await editStore.trouble(session);
      if (turn === reportRef.current && session.loadId === loadIdRef.current) setRefused(why && { why, session });
      return why;
    })();
    reportedRef.current = report;
    return report;
  }, [setRefused]);

  /** Every save of the open edit, one at a time for each place. A refused one is said out loud, and the next that lands takes the notice away. */
  const startSave = useCallback(function start(session: ClipSave, state: QuickEditorState, wall: WallState) {
    savingRef.current = session;
    const result = editStore.save(session, toSavedEdit(session.key, state, wall, Date.now(), recipeRef.current?.()));
    const why = reportSave(session, result);
    savingDoneRef.current = result.then(() => {
      if (savingRef.current !== session) return;
      savingRef.current = null;
      const next = pendingSaveRef.current;
      if (next?.session !== session) return;
      pendingSaveRef.current = null;
      start(session, next.state, next.wall);
    });
    return { result, why };
  }, [reportSave]);

  const flushSave = useCallback(() => {
    const pending = pendingSaveRef.current;
    if (!pending) return;
    pendingSaveRef.current = null;
    startSave(pending.session, pending.state, pending.wall);
  }, [startSave]);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  /** The look the next opened clip starts with, chosen on the finished screen. */
  const nextLookRef = useRef<QuickEditorState | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const stickersMapRef = useRef<Map<string, HTMLImageElement>>(new Map());
  /** The data URL each cached image was made from: ids restart each session, so two clips' stickers can share one. */
  const stickerSourcesRef = useRef<Map<string, string>>(new Map());
  /** Counts sticker images as they load, so the format wall redraws with them. */
  const [stickerLoads, setStickerLoads] = useState(0);
  const exportAbortRef = useRef<AbortController | null>(null);
  const audioNodeRef = useRef<AudioBufferSourceNode | null>(null);
  const lastTweakRef = useRef<{ key: string; at: number } | null>(null);
  const padFlashTimerRef = useRef<number | undefined>(undefined);
  /** Bumped by each source load, so late async work for an older clip is dropped. */
  const loadIdRef = useRef(0);
  /** The clip being edited and the read of its sound, which Export waits on; `abort` stops the read. */
  const sourceLoadRef = useRef<{
    id: number;
    file: File;
    audio: Promise<SourceAudio>;
    abort: AbortController;
    /** What the read found, once it has finished. */
    read?: SourceAudio;
  } | null>(null);
  /** The load whose timeline is set up: once per clip, so a later reading never wipes edits. */
  const timelineLoadRef = useRef(0);
  /** Bumped by each auto-caption run and by any change to the cuts the captions were timed on. */
  const captionRunRef = useRef(0);
  /** Stops the running caption run's worker when the run is dropped. */
  const captionAbortRef = useRef<AbortController | null>(null);
  /** An edit other than the open one that the running captions are for, and what to do with them. */
  const captionForRef = useRef<CaptionFor | null>(null);

  useEffect(() => {
    if (!applied) return;
    if (applied.past !== history.past) { setApplied(null); return; }
    const timer = window.setTimeout(() => setApplied(null), 7500);
    return () => window.clearTimeout(timer);
  }, [applied, history.past]);

  const state = history.present;
  const stateRef = useRef(state);
  stateRef.current = state;
  const musicBuffersRef = useRef(musicBuffers);
  musicBuffersRef.current = musicBuffers;
  /** Edits wait until the loaded clip's timeline is set up, which replaces the history. */
  const timelineReady = () => timelineLoadRef.current === loadIdRef.current;
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const isPlayingRef = useRef(isPlaying);
  isPlayingRef.current = isPlaying;
  const wallRef = useRef(wall);
  wallRef.current = wall;
  const deckModeRef = useRef(deckMode);
  deckModeRef.current = deckMode;

  const musicBuffer = (state.audio.music && musicBuffers.get(state.audio.music.id)) ?? null;
  const mix = mixedAudioFormat(sourceAudio, state, musicBuffer);
  const channels = mix?.numberOfChannels;
  const rate = mix?.sampleRate;
  const [blockedMix, setBlockedMix] = useState<string | null>(null);
  useEffect(() => {
    if (!channels || !rate) return;
    let current = true;
    // A silent project, including the demo, does not need an AAC encoder.
    void aacRate(channels, rate, 'high')
      .then((high) => high ?? aacRate(channels, rate, 'medium'))
      .then((supported) => {
        if (current) setBlockedMix(supported ? null : channels + '/' + rate);
      })
      .catch(() => {
        // Inconclusive probe. The export still checks the exact profile.
        if (current) setBlockedMix(null);
      });
    return () => { current = false; };
  }, [channels, rate]);
  const cannotMake = !mp4Supported
    ? CANNOT_MAKE_MP4
    : mix && blockedMix === channels + '/' + rate
      ? CANNOT_ENCODE_SOUND
      : null;
  /** Said before a clip is open. It never blocks: a clip with no sound still saves. */
  const startWarning = !sourceFile && mp4Supported && !soundSupported ? CANNOT_SAVE_SOUND : null;

  /* ---------- History ---------- */

  const commit = useCallback((updater: StateUpdater) => {
    if (!timelineReady()) return;
    lastTweakRef.current = null;
    setHistory((prev) => {
      const next = updater(prev.present);
      return next === prev.present ? prev : pushHistoryState(prev, next);
    });
  }, []);

  /** A change made once a file has been read: said out loud, with Undo beside it. */
  const commitSaying = useCallback((text: string, updater: StateUpdater) => {
    if (!timelineReady()) return;
    const result = pushHistoryState(historyRef.current, updater(historyRef.current.present));
    lastTweakRef.current = null;
    setHistory(result);
    setApplied({ past: result.past, text });
  }, []);

  const replace = useCallback((updater: StateUpdater) => {
    if (!timelineReady()) return;
    setHistory((prev) => {
      const next = updater(prev.present);
      return next === prev.present ? prev : { ...prev, present: next };
    });
  }, []);

  const beginChange = useCallback(() => {
    if (!timelineReady()) return;
    lastTweakRef.current = null;
    setHistory((prev) => pushHistoryState(prev, prev.present));
  }, []);

  const tweak = useCallback((key: string, updater: StateUpdater) => {
    if (!timelineReady()) return;
    const now = performance.now();
    const last = lastTweakRef.current;
    const continuing = last !== null && last.key === key && now - last.at < TWEAK_WINDOW_MS;
    lastTweakRef.current = { key, at: now };
    setHistory((prev) => {
      const next = updater(prev.present);
      if (next === prev.present) return prev;
      return continuing ? { ...prev, present: next } : pushHistoryState(prev, next);
    });
  }, []);

  const undo = useCallback(() => {
    if (!timelineReady()) return;
    lastTweakRef.current = null;
    setHistory(undoHistory);
  }, []);

  const redo = useCallback(() => {
    if (!timelineReady()) return;
    lastTweakRef.current = null;
    setHistory(redoHistory);
  }, []);

  /* ---------- Sound analysis ---------- */

  const waveformBars = useMemo(() => computeWaveformBars(sourceAudio, WAVEFORM_BARS), [sourceAudio]);
  const sourceChannels = useMemo(
    () => (sourceAudio ? Array.from({ length: sourceAudio.numberOfChannels }, (_, i) => sourceAudio.getChannelData(i)) : []),
    [sourceAudio],
  );
  // Measured once per clip, in whole dB, so the Pro fader shows the threshold in use.
  const autoSilenceDb = useMemo(
    () => Math.round(relativeSilenceThresholdDb(sourceChannels, sourceAudio?.sampleRate ?? 48000)),
    [sourceChannels, sourceAudio],
  );
  const effectiveSilenceDb = silenceDb ?? autoSilenceDb;
  const deferredDb = useDeferredValue(effectiveSilenceDb);
  const deferredPad = useDeferredValue(silencePadMs);
  const rawSilences = useMemo(() => detectAudioSilences(sourceAudio, deferredDb), [sourceAudio, deferredDb]);
  const silences = useMemo(() => padSilences(rawSilences, deferredPad / 1000, undefined, state.sourceDuration), [rawSilences, deferredPad, state.sourceDuration]);
  /** The quiet parts are for the settings on screen now, and not a first guess still being measured again. */
  const silencesReady = deferredDb === effectiveSilenceDb && deferredPad === silencePadMs;
  const silencesNow = () => (silencesReady ? silences : padSilences(detectAudioSilences(sourceAudio, effectiveSilenceDb), silencePadMs / 1000, undefined, state.sourceDuration));
  const beats = useMemo(
    () => (sourceAudio ? detectBeats(sourceChannels, sourceAudio.sampleRate) : []),
    [sourceChannels, sourceAudio],
  );

  /* ---------- Clip Deck readings ---------- */

  const beatsOut = useMemo(() => outputBeats(state, beats), [state, beats]);
  const beatsOutRef = useRef(beatsOut);
  beatsOutRef.current = beatsOut;
  const deadAir = useMemo(() => deadAirLeft(state, silences), [state, silences]);
  // Checked against every measured app at once, as the guide draws them: no app's layout is promised.
  const issue = useMemo(() => safeZoneIssue(state, 'off'), [state]);
  const sparks = useMemo(() => sparksOf(state), [state]);

  /* ---------- Drawing and seeking ---------- */

  const stopAudioPlayback = useCallback(() => {
    const node = audioNodeRef.current;
    if (!node) return;
    try {
      node.stop();
      node.disconnect();
    } catch {
      // Already stopped.
    }
    audioNodeRef.current = null;
  }, []);

  // Keep the interactive surface close to its displayed pixel count. The
  // export renderer still draws in full output coordinates on its own canvas.
  const previewBounds = useRef({ width: 0, height: 0 });
  const drawCompositeNow = useCallback((outputTime: number) => {
    const canvas = previewCanvasRef.current;
    const video = videoRef.current;
    if (!canvas || !video || video.readyState < 2 || video.videoWidth === 0) return;
    const cur = stateRef.current;
    const { width, height } = getOutputDimensions(cur.aspect);
    const bounds = previewBounds.current;
    const density = window.devicePixelRatio || 1;
    // Not on the page yet: another screen may be showing this same picture, so it can't be drawn small.
    const requested = bounds.width ? Math.max(bounds.width / width, bounds.height / height) * density : 0.75;
    // Motion transitions and dissolve holds copy full-size pixel regions.
    const fullSize = cur.segments.some((segment) => segment.transitionIn);
    const scale = fullSize || requested > 0.75 ? 1 : requested > 0.5 ? 0.75 : 0.5;
    if (canvas.width !== width * scale || canvas.height !== height * scale) {
      canvas.width = width * scale;
      canvas.height = height * scale;
    }
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    renderCompositeFrame(ctx, video, video.videoWidth, video.videoHeight, cur, outputTime, {
      stickersMap: stickersMapRef.current,
      filterScale: scale,
    });
  }, []);

  useEffect(() => {
    const canvas = previewCanvasRef.current;
    if (!canvas || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(([entry]) => {
      if (!entry || !entry.contentRect.width || !entry.contentRect.height) return;
      previewBounds.current = entry.contentRect;
      if (!isPlayingRef.current) drawCompositeNow(playhead.get());
    });
    observer.observe(canvas);
    return () => observer.disconnect();
  }, [sourceUrl, mode, drawCompositeNow, playhead]);

  /** Each file's still: its own format at the playhead, on a small offscreen canvas, never the focused card. */
  const drawFileStills = useCallback(
    (edit: QuickEditorState, wall: WallState, jobs: readonly ExportJob[]): Record<string, string> => {
      const video = videoRef.current;
      if (!video || video.readyState < 2 || video.videoWidth === 0) return {};
      const { width, height } = getOutputDimensions(edit.aspect);
      const scale = 180 / width;
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(width * scale));
      canvas.height = Math.max(1, Math.round(height * scale));
      const ctx = canvas.getContext('2d');
      if (!ctx) return {};
      const t = playhead.get();
      const stills: Record<string, string> = {};
      for (const job of jobs) {
        try {
          ctx.setTransform(1, 0, 0, 1, 0, 0);
          ctx.clearRect(0, 0, canvas.width, canvas.height);
          ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
          renderCompositeFrame(ctx, video, video.videoWidth, video.videoHeight, jobState(edit, wall, job.id), t, {
            stickersMap: stickersMapRef.current,
            filterScale: canvas.width / width,
          });
          stills[job.fileName] = canvas.toDataURL('image/jpeg', 0.7);
        } catch {
          // No still is fine; the row just shows none.
        }
      }
      return stills;
    },
    [playhead],
  );

  const seekToOutputTime = useCallback(
    (target: number) => {
      const clamped = clamp(target, 0, totalOutputDuration(stateRef.current));
      playhead.set(clamped);
      const video = videoRef.current;
      if (!video || !video.src) return;
      const mapped = outputTimeToSourceTime(stateRef.current, clamped);
      if (Math.abs(video.currentTime - mapped.sourceTime) > 0.001) {
        video.currentTime = mapped.sourceTime;
      } else {
        drawCompositeNow(clamped);
      }
    },
    [drawCompositeNow, playhead],
  );

  const handleSeek = useCallback(
    (t: number) => {
      setIsPlaying(false);
      seekToOutputTime(t);
    },
    [seekToOutputTime],
  );

  useEffect(() => {
    return () => {
      if (sourceUrl) URL.revokeObjectURL(sourceUrl);
    };
  }, [sourceUrl]);

  // The stage draws its words on a canvas; fetch their fonts before they show, then draw again in them.
  const [fontNews, setFontNews] = useState<FontNews>({ problem: '', lacks: [], titleLacks: [] });
  /** Caption fonts that didn't load, by name. Null until that is known. */
  const [lostFonts, setLostFonts] = useState<string[] | null>(null);
  const fontAskRef = useRef(0);
  const askFonts = useCallback(async () => {
    const ask = ++fontAskRef.current;
    // The same news again is not a change, so nothing is drawn for it.
    const keep = <T,>(next: T) => (prev: T) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next);
    void loadCaptionFonts().then((lost) => { if (ask === fontAskRef.current) setLostFonts(keep<string[] | null>(lost)); });
    const news = await loadCanvasFont(stateRef.current, canPickFont);
    if (ask !== fontAskRef.current) return;
    setFontNews(keep(news));
    if (!isPlayingRef.current) drawCompositeNow(playhead.get());
  }, [drawCompositeNow, playhead, canPickFont]);
  useEffect(() => { void askFonts(); }, [state.captions, state.hookHeadline, state.effects, askFonts]);
  useEffect(() => {
    // One that comes late, or on a second try, is drawn as soon as it is here.
    const late = () => void askFonts();
    document.fonts?.addEventListener('loadingdone', late);
    return () => document.fonts?.removeEventListener('loadingdone', late);
  }, [askFonts]);
  const retryFonts = useCallback(() => { forgetLostFonts(); void askFonts(); }, [askFonts]);

  useEffect(() => {
    for (const sticker of state.stickers) {
      if (stickerSourcesRef.current.get(sticker.id) === sticker.dataUrl) continue;
      // Another image under this id (a restored edit from another clip) is not drawn for this sticker.
      stickersMapRef.current.delete(sticker.id);
      void stickerPicture(sticker.dataUrl).then((img) => {
        // A load the edit has since replaced (another clip's sticker under this id) is dropped.
        if (stateRef.current.stickers.find((s) => s.id === sticker.id)?.dataUrl !== sticker.dataUrl) return;
        if (img) stickersMapRef.current.set(sticker.id, img);
        stickerSourcesRef.current.set(sticker.id, sticker.dataUrl);
        setStickerLoads((n) => n + 1);
        if (!isPlayingRef.current) drawCompositeNow(playhead.get());
      });
    }
  }, [state.stickers, drawCompositeNow, playhead]);
  /** Stickers that were looked at and can't be drawn here. An older Tiltup took some in. */
  const lostStickers = useMemo(
    () => state.stickers.filter((s) => stickerSourcesRef.current.get(s.id) === s.dataUrl && !stickersMapRef.current.has(s.id)),
    [state.stickers, stickerLoads], // eslint-disable-line react-hooks/exhaustive-deps
  );

  // While paused, any edit re-maps the playhead (it may now point at another
  // source frame, or past a shorter end) and redraws.
  useEffect(() => {
    if (!isPlaying && sourceUrl) seekToOutputTime(playhead.get());
  }, [state, isPlaying, mode, sourceUrl, seekToOutputTime, playhead]);

  const handleVideoFrame = () => {
    previewStopsRef.current = 0;
    reopensRef.current = 0;
    if (isPlayingRef.current) return;
    // The preview stays in view beside the boxes, so it is drawn in both modes.
    if (modeRef.current === 'crop') setFrameKey((k) => k + 1);
    drawCompositeNow(playhead.get());
  };

  /**
   * The player gave up on the file. With an edit open that is a damaged stretch, so only the preview
   * stops: the player starts again a second earlier, or from the start when that is damaged too.
   */
  const previewStopsRef = useRef(0);
  /** How often in a row the open clip had to be opened again. */
  const reopensRef = useRef(0);
  const handleVideoError = () => {
    const video = videoRef.current;
    // The clip was open and working. Safari drops its loading while it asks about a download, so it's opened again.
    if (video && timelineReady() && video.error?.code !== MediaError.MEDIA_ERR_DECODE && reopensRef.current < 120) {
      reopensRef.current += 1;
      setIsPlaying(false);
      if (reopensRef.current === 4) setErrorBanner(CLIP_STOPPED);
      const id = loadIdRef.current;
      window.setTimeout(() => {
        if (loadIdRef.current === id && videoRef.current === video) video.load();
      }, 1000);
      return;
    }
    if (!video || !timelineReady() || video.error?.code !== MediaError.MEDIA_ERR_DECODE) {
      rejectVideo(`${WHO} can’t play that file. It may be damaged or in a format it doesn’t know. Save it as an MP4 (H.264) or WebM and open it again.`);
      return;
    }
    setIsPlaying(false);
    setErrorBanner(damagedPreviewCopy(video.currentTime));
    previewStopsRef.current += 1;
    if (previewStopsRef.current > 2) return;
    const before = previewStopsRef.current === 1 ? Math.max(0, playhead.get() - 1) : 0;
    video.load();
    seekToOutputTime(before);
  };

  const attachVideo = useCallback((el: HTMLVideoElement | null) => {
    videoRef.current = el;
    setVideoEl(el);
  }, []);

  /* ---------- Playback ---------- */

  useEffect(() => {
    if (!isPlaying) {
      stopAudioPlayback();
      videoRef.current?.pause();
      return;
    }

    let cancelled = false;
    let rafId = 0;
    const total = totalOutputDuration(stateRef.current);
    const startFrom = playhead.get() >= total - 0.05 ? 0 : playhead.get();
    const clockStart = performance.now();

    const startAudio = async () => {
      if (typeof AudioContext === 'undefined') return;
      const mixed = await renderMixedAudioBuffer(sourceAudio, stateRef.current, musicBuffer);
      if (cancelled || !mixed) return;
      const speaker = await openSpeaker();
      if (cancelled) return;
      stopAudioPlayback();
      const src = speaker.createBufferSource();
      src.buffer = mixed;
      src.connect(speaker.destination);
      // shortcut: the mix starts from the wall clock, not the audio clock, so a
      // slow render drifts a few ms; tie both to AudioContext.currentTime if it shows.
      const offset = startFrom + (performance.now() - clockStart) / 1000;
      src.start(0, clamp(offset, 0, Math.max(0, mixed.duration - 0.01)));
      audioNodeRef.current = src;
    };
    void startAudio().catch(() => { /* It plays without sound. */ });

    const tick = () => {
      if (cancelled) return;
      const outTime = startFrom + (performance.now() - clockStart) / 1000;
      const end = totalOutputDuration(stateRef.current);
      if (outTime >= end) {
        playhead.set(end);
        setIsPlaying(false);
        return;
      }
      playhead.set(outTime);

      const video = videoRef.current;
      if (video) {
        const mapped = outputTimeToSourceTime(stateRef.current, outTime);
        if (mapped.isFrozen || !mapped.segment) {
          if (!video.paused) video.pause();
          if (Math.abs(video.currentTime - mapped.sourceTime) > 0.04) video.currentTime = mapped.sourceTime;
        } else {
          const rate = clamp(segmentSpeedAt(mapped.segment, mapped.localOut), 0.25, 4);
          if (Math.abs(video.playbackRate - rate) > 0.02) video.playbackRate = rate;
          if (Math.abs(video.currentTime - mapped.sourceTime) > 0.14) video.currentTime = mapped.sourceTime;
          if (video.paused) void video.play().catch(() => {});
        }
      }
      drawCompositeNow(outTime);
      rafId = requestAnimationFrame(tick);
    };
    rafId = requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      stopAudioPlayback();
      videoRef.current?.pause();
    };
  }, [isPlaying, sourceAudio, musicBuffer, drawCompositeNow, stopAudioPlayback, playhead]);

  const togglePlay = useCallback(() => setIsPlaying((p) => !p), []);

  /* ---------- Loading ---------- */

  const handleLoadFile = useCallback(
    async (file: File, sample = false) => {
      setErrorBanner(null);
      setIsPlaying(false);
      stopAudioPlayback();
      captionRunRef.current += 1;
      captionAbortRef.current?.abort();
      captionForRef.current = null;
      setCaptionStatus({ state: 'idle' });
      setZapSaved(null);
      setZapAsk(null);
      setZapPair(null);
      // Each clip starts on its own dead-air threshold.
      setSilenceDb(null);
      setDeckNote(null);
      // The last change to the clip being left is saved under its own key.
      flushSave();
      setSaveSession(null);
      setRestoreOffer(null);
      setMusicNotSaved(false);
      setReviewOpen(false);
      setSourceSize({ w: 0, h: 0 });
      setSourceRate(null);
      playhead.set(0);
      setRefused(null);
      setNewerEdit(false);
      setQuestion((asked) => (asked?.kind === 'missing' ? null : asked));
      const loadId = ++loadIdRef.current;
      // The previous clip's sound goes now, and Export waits for this read,
      // so this video never goes out with that sound, or silent before its own is read.
      // The last clip's read stops, and its samples are let go; so does a caption run on its sound.
      sourceLoadRef.current?.abort.abort();
      captionAbortRef.current?.abort();
      const abort = new AbortController();
      const audio = readSourceAudio(file, browserAudioDeps(), abort.signal);
      const load: NonNullable<typeof sourceLoadRef.current> = { id: loadId, file, audio, abort };
      void audio.then((read) => {
        load.read = read;
      });
      sourceLoadRef.current = load;
      setSourceSound(null);
      const url = URL.createObjectURL(file);
      withViewTransition(() => {
        setSourceFile(file);
        setSourceUrl(url);
        setIsSample(sample);
        setMode('preview');
        setExportModalOpen(false);
      });

      const read = await audio;
      if (loadId !== loadIdRef.current) return;
      setSourceSound(read);
    },
    [stopAudioPlayback, playhead, flushSave, setRefused],
  );

  const handleLoadedMetadata = () => {
    const video = videoRef.current;
    const load = sourceLoadRef.current;
    if (reopensRef.current > 3) setErrorBanner((now) => (now === CLIP_STOPPED ? null : now));
    // An iPhone forgets a moment that is asked for before it has the length.
    if (reopensRef.current) seekToOutputTime(playhead.get());
    reopensRef.current = 0;
    // A preview loaded again after damaged video keeps the edit that is open.
    if (!video || !load || timelineReady()) return;
    setSourceSize({ w: video.videoWidth, h: video.videoHeight });
    // `stated` is the length the file gives, which its saved edit is found by.
    const startTimeline = (fps: 30 | 60, duration: number, selectionEnd = duration, stated = duration) => {
      if (load.id !== loadIdRef.current || timelineLoadRef.current === load.id) return;
      timelineLoadRef.current = load.id;
      lastTweakRef.current = null;
      const initial = createInitialEditorState(duration);
      // Keep the original duration for project identity and manual extension.
      initial.segments[0].sourceEnd = selectionEnd;
      initial.fps = fps;
      // The person's own way of starting, where the screen has settings for it.
      const chosen = startWith?.(initial);
      let startWall = chosen?.wall ?? createWallState(initial);
      // The edit always holds the focused card's layout.
      let startState = chosen?.state ?? applyFormat(initial, startWall, startWall.focused);
      // Only the built-in sample opens framed: its camera inset is known. An opened file starts
      // on the whole picture with no camera marked, since the editor finds no cameras.
      if (isSampleFile(load.file) && video.videoWidth > 0 && video.videoHeight > 0) {
        const seeded = seedSampleEdit(startState, startWall, video.videoWidth / video.videoHeight);
        startState = seeded.state;
        startWall = seeded.wall;
      }
      // Only the exact File constructed from a bundled demo can carry a demo crop.
      const demo = import.meta.env.MODE === 'showcase' ? demoFraming.get(load.file) : undefined;
      if (demo && demo.mode !== 'whole') {
        const full = {x: 0, y: 0, w: 1, h: 1};
        const split = demo.mode === 'camera';
        const framed = applyFormat(startState, startWall, split ? 'cam_top' : 'gameplay');
        startState = withGamePan({ ...framed, gameRect: full,
          ...(split ? { camRect: full, camSplitRatio: 81 / 256 } : {}),
        }, video.videoWidth / video.videoHeight, demo.pan);
        startWall = confirmBoxes(startWall, startState);
      }
      if (nextLookRef.current) startState = carryLook(nextLookRef.current, startState);
      nextLookRef.current = null;
      const fresh = createHistory(startState);
      // Already as the wall effect leaves it, so an untouched edit is never saved.
      const freshWall = syncWallToState(startWall, fresh.present);
      setWall(freshWall);
      setEffectsOpen(false);
      savedBaseRef.current = { state: fresh.present, wall: freshWall };
      setHistory(fresh);
      setTrimStartInput('0');
      setTrimEndInput(selectionEnd.toFixed(1));
      // Saving starts once any saved edit of this clip has been read, so it can be offered first.
      void (async () => {
        const key = await editKey(load.file, stated, video.videoWidth, video.videoHeight, load.abort.signal);
        if (load.id !== loadIdRef.current) return;
        if (!key) {
          setRefused({ why: 'browser', session: null });
          return;
        }
        await editStore.dropExpired(Date.now());
        const saved = await editStore.load(key);
        if (load.id !== loadIdRef.current) return;
        const restored = saved ? restoreSavedEdit(saved, duration) ?? restoreSavedEdit(saved, stated) : null;
        const newer = await holdsUnreadableEdit(key);
        if (load.id !== loadIdRef.current) return;
        setNewerEdit(newer);
        const past = saved && restored && ['beta', 'desktop'].includes(import.meta.env.MODE)
          ? recoverSteps(saved, duration) : [];
        const session = { key, revision: saved?.revision ?? null, loadId: load.id };
        if (saved && restored && requestedEdit(load.file, key, saved.revision) && !editedSinceLoad()) {
          // Picking a project is already an explicit choice. A plain file open, an intervening
          // edit or a newer revision from another tab still gets the two-way decision.
          reserveEditorIds(idsOf(restored.state));
          savedBaseRef.current = restored;
          reserveEditorIds(past.flatMap(idsOf));
          setHistory({ ...createHistory(restored.state), past });
          setWall(restored.wall);
          setSavedWith({ file: load.file, recipe: saved.recipe });
          setMusicNotSaved(saved.hadMusic === true);
          setIsPlaying(false);
          playhead.set(0);
        } else if (saved && restored) {
          setInspector(true);
          setRestoreOffer({ session, past, ...restored, hadMusic: saved.hadMusic === true, saved: { file: load.file, recipe: saved.recipe } });
        }
        setSaveSession(session);
      })();
    };
    const duration = Number.isFinite(video.duration) && video.duration > 0.1 ? video.duration : undefined;
    const partialSound = duration === undefined || load.file.type === 'video/mp4' || /\.mp4$/i.test(load.file.name);
    const { signal } = load.abort;
    void (async () => {
      const [end, rate] = await Promise.all([
        partialSound ? measureVideoEnd(load.file, signal, duration).catch(() => null) : null,
        measureVideoRate(load.file, signal).catch(() => null),
      ]);
      const fps = await startingFps(rate);
      // With a format it can't read, a browser plays the sound and says nothing. Safari can be a moment late with a good one.
      if (!video.videoWidth && !signal.aborted) await pictured(video);
      const length = duration ?? end;
      const missing = length === null ? null : await findMissingFootage(load.file, length, signal).catch(() => null);
      if (signal.aborted || load.id !== loadIdRef.current || timelineReady()) return;
      setSourceRate(rate);
      setSourceSize({ w: video.videoWidth, h: video.videoHeight });
      if (!video.videoWidth) {
        rejectVideo(NO_PICTURE);
      } else if (length === null) {
        rejectVideo('Couldn’t read this video’s length. Try exporting it as an MP4 and opening it again.');
      } else if (!missing) {
        startTimeline(fps, length, end ?? length);
      } else if (missing.usable === 0) {
        rejectVideo('None of this video’s picture is in the file. Download or export the video again.');
      } else {
        // Said before any editing, and the part that is there is used only when the creator picks it.
        setQuestion({
          kind: 'missing', loadId: load.id, missing,
          use: () => startTimeline(fps, missing.usable, missing.usable, length),
        });
      }
    })();
    video.currentTime = 0;
  };

  // On a large file the creator can edit before verification completes. An
  // in-progress digest cannot be finished by the pagehide flush.
  const baseEdit = savedBaseRef.current;
  const unsaved = saveFailed || (!saveSession && timelineReady() && !!baseEdit &&
    (baseEdit.state !== state || baseEdit.wall !== wall));
  const saveSessionRef = useRef(saveSession);
  saveSessionRef.current = saveSession;
  const chooseFile = useCallback(() => {
    nextLookRef.current = null;
    fileInputRef.current?.click();
  }, []);
  /** The finished screen stays up until a clip is picked, so a cancelled picker loses nothing. */
  const nextClip = useCallback((keepLook: boolean) => {
    nextLookRef.current = keepLook ? stateRef.current : null;
    fileInputRef.current?.click();
  }, []);

  /** The video chosen last, until it opens or is turned down. A newer choice stops the one before it. */
  const choiceRef = useRef<AbortController | null>(null);
  /** The name of a chosen video that is slow to be read, while the open clip stays up. */
  const [slowFile, setSlowFile] = useState<string | null>(null);
  const choose = useCallback(() => {
    choiceRef.current?.abort();
    const choice = choiceRef.current = new AbortController();
    setSlowFile(null);
    // A question about the video chosen before this one is out of date.
    setQuestion((asked) => (asked?.kind === 'replace' ? null : asked));
    return choice.signal;
  }, []);
  const stopChoice = useCallback(() => void choose(), [choose]);
  useEffect(() => () => choiceRef.current?.abort(), []);

  /**
   * While the latest change is only in this tab, another clip replaces it only once the creator says so.
   * Reading a video takes time and the edit can change meanwhile, so this looks at the edit as it is now,
   * and a save still on its way is heard out first. One that takes too long counts as not saved.
   */
  const replaceClip = useCallback(async (signal: AbortSignal, open: () => void) => {
    const saved = async () => {
      for (let heard: unknown; heard !== reportedRef.current || savingRef.current === saveSessionRef.current;) {
        if (!saveSessionRef.current) return;
        heard = reportedRef.current;
        await Promise.all([savingDoneRef.current, heard]);
      }
    };
    const inTime = await Promise.race([saved().then(() => true), new Promise<boolean>((done) => { window.setTimeout(done, 3000, false); })]);
    if (signal.aborted) return;
    const base = savedBaseRef.current;
    const onlyHere = !inTime || refusedRef.current !== null || (!saveSessionRef.current && timelineReady() && base !== null &&
      (base.state !== stateRef.current || base.wall !== wallRef.current));
    if (onlyHere && sourceLoadRef.current) setQuestion({ kind: 'replace', open });
    else open();
  }, []);

  // With a clip open, the new file has to play first: a bad one leaves the open clip where it was.
  const openFile = useCallback((file: File) => {
    const signal = choose();
    const open = () => void handleLoadFile(file);
    if (!sourceLoadRef.current) { open(); return; }
    // A slow disk isn't a bad file, and it isn't a good one yet either: the open clip stays until it is known.
    const slow = window.setTimeout(() => { if (!signal.aborted) setSlowFile(file.name); }, 1500);
    void playable(file, signal).then((ok) => {
      window.clearTimeout(slow);
      if (signal.aborted) return;
      setSlowFile(null);
      if (ok) void replaceClip(signal, open);
      else setErrorBanner(`${WHO} can’t show “${file.name}”, so your open clip is still here. Save it as an MP4 (H.264) or WebM and open it again.`);
    });
  }, [choose, handleLoadFile, replaceClip]);
  const loadSample = useCallback(async () => {
    // A clip chosen or dropped while the sample is being made wins.
    const signal = choose();
    setErrorBanner(null);
    setSampleLoading(true);
    try {
      const sample = await createSampleClipFile();
      if (!signal.aborted) await replaceClip(signal, () => void handleLoadFile(sample, true));
    } catch (err) {
      if (!signal.aborted) setErrorBanner(err instanceof Error ? err.message : 'Could not make the sample clip.');
    } finally {
      setSampleLoading(false);
    }
  }, [choose, handleLoadFile, replaceClip]);
  const dropFile = useCallback((file: File) => {
    // Browsers leave the type empty for some files (.mkv on Windows); the video's onError catches those.
    if (file.type && !file.type.startsWith('video/')) {
      setErrorBanner('That isn’t a video file. Drop an MP4 or WebM clip.');
      return;
    }
    openFile(file);
  }, [openFile]);

  const rejectVideo = (message: string | null) => {
    loadIdRef.current += 1;
    sourceLoadRef.current?.abort.abort();
    sourceLoadRef.current = null;
    flushSave();
    setSaveSession(null);
    setRestoreOffer(null);
    setMusicNotSaved(false);
    setReviewOpen(false);
    setIsPlaying(false);
    stopAudioPlayback();
    setSourceFile(null);
    setSourceUrl(null);
    setSourceSound(null);
    setIsSample(false);
    setErrorBanner(message);
  };

  /** The open clip's own saves are let finish, so its last change is never mistaken for another tab's. */
  const settleSaves = async () => {
    while (saveSession && savingRef.current === saveSession) await savingDoneRef.current;
  };
  /**
   * Saves this edit in the place the creator chose, and saving carries on from there. The place is never looked
   * up again here: whatever another tab saved there since is not what they chose to replace, so it is refused.
   */
  const saveAt = async (session: ClipSave) => {
    await settleSaves();
    // Another clip can have opened in the meantime, and the edit on the screen is that one's now.
    if (session.loadId !== loadIdRef.current) return null;
    const { result, why } = startSave(session, stateRef.current, wallRef.current);
    if (await result && session.loadId === loadIdRef.current) setSaveSession(session);
    return why;
  };
  /** The other tab's edit can't be brought back, so this asks first, about the edit kept there now. */
  const askToReplace = async (own: ClipSave, again: boolean) => {
    await settleSaves();
    const kept = await editStore.takeOver(own);
    if (own.loadId !== loadIdRef.current) return;
    if (!kept) setRefused({ why: 'browser', session: own });
    // Deleted since: there is nothing left to lose. One saved there first is still refused.
    else if (kept.revision === null) void saveAt({ ...kept, loadId: own.loadId });
    else setQuestion((asked) => asked ?? { kind: 'over', loadId: own.loadId, kept, again });
  };
  /**
   * The way out of each refused save. A write the browser dropped is tried again exactly where it was going.
   * A deleted edit is saved as a new one, which only an empty place takes. Neither can replace another tab's edit.
   */
  const keepThisEdit = saveSession ? () => {
    const { key, loadId } = saveSession;
    if (saveTrouble === 'other') void askToReplace(saveSession, false);
    else if (saveTrouble === 'gone') void saveAt({ key, revision: null, loadId });
    else void saveAt(refused?.session ?? saveSession);
  } : null;
  /** The open clip closes with its saved edit. Left open, everything done to it afterwards would have nowhere to go. */
  const closeDeleted = () => {
    if (!saveSession || saveSession.loadId !== loadIdRef.current) return;
    pendingSaveRef.current = null;
    rejectVideo(null);
  };
  const deleteEdit = async (row: { key: string; revision: string }) => {
    const open = saveSession?.key === row.key;
    await settleSaves();
    // The list may have been read before this tab's last save. A change from another tab matches neither.
    const gone = await editStore.remove({ key: row.key, revision: row.revision }) || (open && await editStore.remove(saveSession));
    if (gone && open) closeDeleted();
    return gone;
  };
  const deleteAllEdits = async () => {
    await settleSaves();
    const cleared = await clearSavedEdits();
    // A clip that was only opened has nothing saved, so it can stay.
    if (cleared && saveSession?.revision) closeDeleted();
    return cleared;
  };

  /* ---------- Saved edit ---------- */

  // Begin the revision check immediately. Waiting for pagehide can lose the
  // IndexedDB read callback when the document goes away during a refresh.
  useEffect(() => {
    pendingSaveRef.current = null;
    if (!saveSession) return;
    const base = savedBaseRef.current;
    if (base && base.state === state && base.wall === wall) return;
    pendingSaveRef.current = { session: saveSession, state, wall };
    if (savingRef.current !== saveSession) flushSave();
  }, [saveSession, state, wall, flushSave]);

  // Match only a committed revision. Refused or unfinished saves cannot lend
  // their history to an older edit on disk.
  useEffect(() => {
    if (!['beta', 'desktop'].includes(import.meta.env.MODE) || !saveSession || restoreOffer || saveFailed) return;
    const leave = () => {
      if (saveSession.revision && !savingRef.current && !pendingSaveRef.current) {
        leaveProject(saveSession.revision, history.past);
      }
    };
    window.addEventListener('pagehide', leave);
    return () => window.removeEventListener('pagehide', leave);
  }, [saveSession, restoreOffer, saveFailed, history.past]);

  // Start a waiting write before the document is hidden or replaced.
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === 'hidden') flushSave();
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('pagehide', flushSave);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('pagehide', flushSave);
      flushSave();
    };
  }, [flushSave]);

  // With the latest change only in this tab, the browser asks before the tab closes or reloads.
  useEffect(() => {
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (!unsaved && !savingRef.current && !pendingSaveRef.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [unsaved]);

  /** Whether the clip has been changed since it loaded: with an offer up, changed before answering it. */
  const editedSinceLoad = () => {
    const base = savedBaseRef.current;
    return base !== null && (base.state !== stateRef.current || base.wall !== wallRef.current);
  };

  /** In Pro the prompt's buttons go with it, so focus moves on to the open tab. (Simple moves it to the picked card.) */
  const refocusProTab = () => {
    if (deckModeRef.current !== 'pro') return;
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.qe-tab[aria-selected="true"]')?.focus());
  };

  const handlePickUp = useCallback(() => {
    const offer = restoreOffer;
    if (!offer || !timelineReady()) return;
    setIsPlaying(false);
    lastTweakRef.current = null;
    reserveEditorIds(idsOf(offer.state));
    if (editedSinceLoad()) {
      // Changes made before answering are not dropped: the saved edit goes on top of them as one
      // step, so Undo brings them back. They were saved over it, so it is stored again; the save
      // still waiting is theirs, and is let go.
      pendingSaveRef.current = null;
      setHistory((prev) => pushHistoryState(prev, offer.state));
      const { session, state, wall } = offer;
      void reportSave(session, editStore.save(session, toSavedEdit(session.key, state, wall, Date.now(), offer.saved.recipe)));
    } else {
      reserveEditorIds(offer.past.flatMap(idsOf));
      setHistory({ ...createHistory(offer.state), past: offer.past });
    }
    savedBaseRef.current = { state: offer.state, wall: offer.wall };
    setWall(offer.wall);
    setSavedWith(offer.saved);
    setZapSaved(null);
    setZapPair(null);
    setDeckNote(null);
    playhead.set(0);
    setRestoreOffer(null);
    setMusicNotSaved(offer.hadMusic);
    refocusProTab();
  }, [restoreOffer, playhead, reportSave]);

  // Both answers that let the saved edit go ask first: it can't be brought back.
  const handleStartFresh = useCallback(() => {
    if (restoreOffer) setQuestion({ kind: 'fresh' });
  }, [restoreOffer]);

  const startFreshNow = useCallback(() => {
    const offer = restoreOffer;
    if (!offer) return;
    setRestoreOffer(null);
    // An untouched clip forgets the saved edit. A changed one has already been saved in its place.
    if (!editedSinceLoad()) void reportSave(offer.session, editStore.remove(offer.session));
    refocusProTab();
  }, [restoreOffer, reportSave]);

  /* ---------- Timeline actions ---------- */

  const handleSplit = useCallback(() => {
    setIsPlaying(false);
    const t = playhead.get();
    const cur = stateRef.current;
    if (!splitSegmentAt(cur.segments, cur.effects, t).createdSegmentId) {
      setErrorBanner('Move the playhead away from a cut before splitting.');
      return;
    }
    setErrorBanner(null);
    commit((prev) => {
      const split = splitSegmentAt(prev.segments, prev.effects, t);
      return split.createdSegmentId
        ? { ...retimeSegments(prev, split.segments).state, selectedSegmentId: split.createdSegmentId }
        : prev;
    });
  }, [commit, playhead]);

  const handleDelete = useCallback(() => {
    setIsPlaying(false);
    commit((prev) => {
      const targetId = prev.selectedSegmentId ?? prev.segments[0]?.id;
      if (!targetId || prev.segments.length <= 1) return prev;
      const index = prev.segments.findIndex(segment => segment.id === targetId);
      if (index < 0) return prev;
      const span = segmentOutputSpans(prev)[index];
      return cutOutputRange(prev, span.start, span.end);
    });
  }, [commit]);

  // The compact timeline selects by playhead. The Pro timeline selects by ID.
  // Both close the gap and retime the accompanying effects in one undo step.
  const removeAtPlayhead = useCallback(() => {
    setIsPlaying(false);
    const time = playhead.get();
    commit(prev => {
      if (prev.segments.length < 2) return prev;
      const spans = segmentOutputSpans(prev);
      const span = spans.find(item => time >= item.start && time < item.end) ?? spans[spans.length - 1];
      return cutOutputRange(prev, span.start, span.end);
    });
  }, [commit, playhead]);

  const handleCutSilences = useCallback(() => {
    if (silences.length === 0) return;
    setIsPlaying(false);
    // Cut once here so the strip knows both edits and can close the gaps between them.
    const before = stateRef.current;
    const after = cutQuietGaps(before, silences);
    setZapPair({ gaps: before, cut: after });
    commit((prev) => (prev === before ? after : cutQuietGaps(prev, silences)));
    playhead.set(0);
  }, [commit, silences, playhead]);

  const handleAddHook = useCallback(() => {
    if (!sourceAudio) return;
    const kept = keptSourceRanges(stateRef.current.segments);
    const start = findLoudestWindow(sourceAudio.getChannelData(0), sourceAudio.sampleRate, kept);
    if (start === null) {
      setErrorBanner('This clip has no sound to pick a hook from.');
      return;
    }
    // A kept range shorter than the hook would otherwise pull in footage the creator cut.
    const range = kept.find((r) => start >= r.start && start < r.end);
    const seconds = range ? Math.min(HOOK_SECONDS, range.end - start) : HOOK_SECONDS;
    setErrorBanner(null);
    setIsPlaying(false);
    commit((prev) => addHookTeaser(prev, start, seconds));
    playhead.set(0);
  }, [sourceAudio, commit, playhead]);

  const handleRemoveHook = useCallback(() => {
    setIsPlaying(false);
    commit(removeHookTeaser);
    playhead.set(0);
  }, [commit, playhead]);

  /* ---------- Inspector actions ---------- */

  const handleApplyVibe = useCallback(
    (bundleId: VibeBundleId) => {
      setErrorBanner(null);
      const at = snapToBeat(beatsOutRef.current, playhead.get());
      commit((prev) => applyVibeBundle(prev, bundleId, at));
    },
    [commit, playhead],
  );

  const handleAddEffect = useCallback(
    (type: EffectKind) => {
      const cur = stateRef.current;
      const spec = {
        type,
        start: clamp(playhead.get(), 0, totalOutputDuration(cur)),
        ...EFFECT_PRESETS[type],
        target: effectTarget,
        label: type === 'callout' ? calloutLabel || 'CLUTCH' : undefined,
      };
      const check = addEffectSafe(cur.effects, spec);
      if (check.error) {
        setErrorBanner(check.error);
        return;
      }
      setErrorBanner(null);
      commit((prev) => {
        const res = addEffectSafe(prev.effects, spec);
        return res.error ? prev : followFreezes(prev, { ...prev, effects: res.effects });
      });
    },
    [commit, playhead, effectTarget, calloutLabel],
  );

  // Auto-captions are timed against the cuts at the start of the run, so a run
  // whose clip or cuts change is dropped rather than written into the new edit.
  const captionCuts = useMemo(() => captionCutsKey(state.segments, state.effects), [state.segments, state.effects]);
  useEffect(() => {
    // Captions for another edit are timed on that one.
    if (captionForRef.current) return;
    captionRunRef.current += 1;
    captionAbortRef.current?.abort();
    setCaptionStatus((s) => (s.state === 'loading' || s.state === 'transcribing' ? CAPTION_TIMING_CHANGED : s));
  }, [captionCuts]);

  const cancelCaptions = useCallback(() => {
    captionRunRef.current += 1;
    captionAbortRef.current?.abort();
    captionForRef.current = null;
    setCaptionStatus({ state: 'idle' });
  }, []);

  const handleAutoCaptions = useCallback(async (approved = false, other: CaptionFor | null = null) => {
    const load = sourceLoadRef.current;
    if (!load) return;
    captionForRef.current = other;
    const run = ++captionRunRef.current;
    captionAbortRef.current?.abort();
    const abort = new AbortController();
    captionAbortRef.current = abort;
    const loadId = loadIdRef.current;
    const start = other?.edit ?? stateRef.current;
    const cuts = captionCutsKey(start.segments, start.effects);
    // The cuts check covers a timeline change drawn before the effect above bumps the run.
    const current = () =>
      !abort.signal.aborted &&
      run === captionRunRef.current &&
      loadId === loadIdRef.current &&
      (other !== null || captionCutsKey(stateRef.current.segments, stateRef.current.effects) === cuts);
    try {
      // Reuse the import's read. A second request, replacement or cut cancels
      // this intent before any model files are requested.
      if (!load.read) setCaptionStatus({ state: 'loading', detail: 'Reading sound for captions…' });
      const read = load.read ?? (await load.audio);
      if (!current()) return;
      const audio = soundOf(read);
      if (!audio) {
        const reason = read.kind === 'failed' ? sourceAudioProblem(read) : 'This video has no sound to caption.';
        setCaptionStatus({ state: 'error', message: reason + ' Add captions by hand or import an .srt or .vtt file.' });
        return;
      }
      // Ask only after finding usable audio. Permission is for this action and source only.
      if (!approved) {
        setCaptionStatus({ state: 'idle' });
        setQuestion((open) => open ?? { kind: 'speech', loadId: load.id, replaces: start.captions.lines.length > 0 });
        return;
      }
      const lines = await runBrowserAutoCaptions(
        audio,
        start,
        (status) => {
          if (current()) setCaptionStatus(status);
        },
        abort.signal,
      );
      if (!current()) return;
      if (lines.length === 0) {
        setCaptionStatus({ state: 'done', lineCount: 0 });
        return;
      }
      if (other) {
        captionForRef.current = null;
        other.done(lines);
        return;
      }
      // A cut change not drawn yet is already in prev, so the lines land only on the cuts they were timed on.
      commit((prev) => {
        if (captionCutsKey(prev.segments, prev.effects) === cuts) {
          return { ...prev, captions: { ...prev.captions, enabled: true, lines } };
        }
        // Outside the updater, and the same message however often React calls it.
        queueMicrotask(() => setCaptionStatus(CAPTION_TIMING_CHANGED));
        return prev;
      });
    } catch (err) {
      if (!current()) return;
      setCaptionStatus({
        state: 'error',
        message: err instanceof Error ? err.message : 'The captions weren’t made.',
      });
    }
  }, [commit]);

  /** Files picked while another is being read are taken in the order they were picked. */
  const readingRef = useRef<Promise<unknown>>(Promise.resolve());
  const inTurn = useCallback(<T,>(read: () => Promise<T>): Promise<T> => {
    const mine = readingRef.current.then(read);
    readingRef.current = mine.catch(() => undefined);
    return mine;
  }, []);

  const handleImportSubtitles = useCallback(
    async (file: File) => {
      const loadId = loadIdRef.current;
      // Now and not once it is read, so what was wrong with the file before this one stays up.
      setErrorBanner(null);
      const read = await inTurn(() => readSubtitles(file));
      if (loadId !== loadIdRef.current) return;
      if ('problem' in read) {
        setErrorBanner(read.problem);
        return;
      }
      // An earlier speech request cannot overwrite imported subtitles.
      cancelCaptions();
      const { lines, backwards } = read;
      commitSaying(subtitlesAdded(lines, stateRef.current, backwards), (prev) => ({ ...prev, captions: { ...prev.captions, enabled: true, lines } }));
    },
    [cancelCaptions, commitSaying, inTurn],
  );

  /** `instead`: the sticker it takes the place of, at the same spot and time. */
  const handleAddStickerFile = useCallback(
    async (file: File, instead?: string) => {
      const loadId = loadIdRef.current;
      setErrorBanner(null);
      const read = await inTurn(() => readSticker(file));
      if (loadId !== loadIdRef.current) return;
      if ('problem' in read) {
        setErrorBanner(read.problem);
        return;
      }
      if (instead) {
        // Removed while the picture was being read: there is no place for it any more.
        if (!stateRef.current.stickers.some((s) => s.id === instead)) return;
        commitSaying('Sticker replaced', (prev) => ({ ...prev, stickers: prev.stickers.map((s) => (s.id === instead ? { ...s, name: file.name, dataUrl: read.dataUrl } : s)) }));
        return;
      }
      const total = totalOutputDuration(stateRef.current);
      const start = clamp(playhead.get(), 0, Math.max(0, total - 0.5));
      const end = Math.min(total, start + 2.5);
      const sticker = { id: nextEditorId('stk'), name: file.name, dataUrl: read.dataUrl, x: 0.5, y: 0.32, scale: 0.28, start, end };
      commitSaying('Sticker added', (prev) => {
        // One already in that spot at that time would be hidden under it, so it goes a step to the side.
        const near = prev.stickers.filter((s) => s.start < end && s.end > start);
        for (let step = 0; step < 5 && near.some((s) => Math.hypot(s.x - sticker.x, s.y - sticker.y) < 0.02); step += 1) { sticker.x += 0.06; sticker.y += 0.06; }
        return { ...prev, stickers: [...prev.stickers, sticker] };
      });
    },
    [commitSaying, inTurn, playhead],
  );

  const removeSticker = useCallback(
    (id: string) => commitSaying('Sticker removed', (prev) => ({ ...prev, stickers: prev.stickers.filter((s) => s.id !== id) })),
    [commitSaying],
  );

  const handleApplyTrim = useCallback(() => {
    const start = typedSeconds(trimStartInput || '0');
    const end = typedSeconds(trimEndInput || String(stateRef.current.sourceDuration));
    if (start === null || end === null) {
      setErrorBanner('Type each time in seconds, like 4.5, or as 0:04.5.');
      return;
    }
    setErrorBanner(null);
    commit((prev) => trimKeptFootage(prev, start, end));
    playhead.set(0);
  }, [commit, playhead, trimStartInput, trimEndInput]);

  const handleAddMusicFile = useCallback(
    async (file: File) => {
      const read = await readSourceAudio(file, browserAudioDeps());
      const decoded = soundOf(read);
      if (!decoded || decoded.duration <= 0) {
        // A file with no sound is told apart from sound this browser couldn't read.
        setErrorBanner(
          read.kind === 'failed'
            ? read.reason === 'too-large'
              ? `That file’s sound is too long for ${inDesktop ? 'Tiltup' : 'this browser'} to hold.`
              : `${WHO} couldn’t read that file’s sound.`
            : 'That file has no sound.',
        );
        return;
      }
      setErrorBanner(null);
      const id = nextEditorId('music');
      setMusicBuffers((prev) => new Map(prev).set(id, decoded));
      commit((prev) => ({
        ...prev,
        audio: {
          ...prev.audio,
          music: { id, name: file.name, volume: 0.35, loop: true, fadeIn: 0.5, fadeOut: 1, duckUnderVoice: true },
        },
      }));
    },
    [commit],
  );

  // The decoded music stays loaded after Remove, so Undo brings it back.
  const handleRemoveMusic = useCallback(() => {
    commit((prev) => ({ ...prev, audio: { ...prev.audio, music: null } }));
  }, [commit]);

  const addMusicFile = useCallback((file: File) => void handleAddMusicFile(file), [handleAddMusicFile]);
  /** Captions for an edit that isn't the open one, such as the clip a set of versions is made from. */
  const captionEdit = useCallback((edit: QuickEditorState, done: CaptionFor['done']) => void handleAutoCaptions(false, { edit, done }), [handleAutoCaptions]);
  const autoCaptions = useCallback(() => {
    if (captionStatus.state === 'loading' || captionStatus.state === 'transcribing') cancelCaptions();
    else void handleAutoCaptions();
  }, [captionStatus.state, cancelCaptions, handleAutoCaptions]);
  const importSubtitles = useCallback((file: File) => void handleImportSubtitles(file), [handleImportSubtitles]);

  const handleSaveEmote = useCallback(() => {
    const video = videoRef.current;
    if (!video || video.videoWidth === 0) return;
    const canvas = renderCamEmote(video, video.videoWidth, video.videoHeight, stateRef.current.camRect, 112);
    const name = `${baseName(sourceFile)}-emote-112.png`;
    canvas.toBlob((blob) => {
      if (blob) downloadBlob(blob, name);
      else setErrorBanner(`${WHO} couldn’t make the picture.`);
    }, 'image/png');
  }, [sourceFile]);

  /* ---------- Clip Deck actions ---------- */

  const handlePad = useCallback(
    (pad: PadKind) => {
      const at = snapToBeat(beatsOutRef.current, playhead.get());
      const result = hitPad(stateRef.current, pad, at, calloutLabel);
      setDeckNote(result.note);
      window.clearTimeout(padFlashTimerRef.current);
      setPadFlash(pad);
      padFlashTimerRef.current = window.setTimeout(() => setPadFlash(null), PAD_FLASH_MS);
      if (result.state === stateRef.current) return;
      commit((prev) => (prev === stateRef.current ? result.state : hitPad(prev, pad, at, calloutLabel).state));
    },
    [commit, playhead, calloutLabel],
  );

  useEffect(() => () => window.clearTimeout(padFlashTimerRef.current), []);

  // Leaving the page stops a running export and lets go of the sound hardware.
  useEffect(
    () => () => {
      exportAbortRef.current?.abort();
      sourceLoadRef.current?.abort.abort();
      captionAbortRef.current?.abort();
      restSpeaker();
    },
    [],
  );

  const handleRemoveSpark = useCallback(
    (id: string) => {
      setDeckNote(null);
      commit((prev) => removePadHit(prev, id));
    },
    [commit],
  );

  const handleCaptions = useCallback(
    (on: boolean) => {
      if (!on) cancelCaptions();
      const { lines } = stateRef.current.captions;
      if (on && lines.length === 0) {
        void handleAutoCaptions();
        return;
      }
      commit((prev) => (prev.captions.enabled === on ? prev : { ...prev, captions: { ...prev.captions, enabled: on } }));
    },
    [commit, handleAutoCaptions, cancelCaptions],
  );

  const handleHook = useCallback(
    (on: boolean) => (on ? handleAddHook() : handleRemoveHook()),
    [handleAddHook, handleRemoveHook],
  );

  /** Cuts the dead air, or asks first; true when it asked. */
  const handleZap = useCallback((): boolean => {
    const total = totalOutputDuration(state);
    // A cut of more than a third of the clip waits for Cut.
    if (zapNeedsConfirm(deadAir.seconds, total)) {
      setZapAsk({ state, silences, cut: deadAir.seconds, total });
      return true;
    }
    setZapAsk(null);
    setZapSaved(deadAir.seconds);
    handleCutSilences();
    return false;
  }, [state, silences, deadAir.seconds, handleCutSilences]);

  // The question is about this edit and these gaps; any change to either takes it away.
  useEffect(() => {
    setZapAsk((ask) => (ask && (ask.state !== state || ask.silences !== silences) ? null : ask));
  }, [state, silences]);
  const zapQuestion = zapAsk && zapAsk.state === state && zapAsk.silences === silences ? zapAsk : null;

  const handleZapCut = useCallback(() => {
    const ask = zapAsk;
    setZapAsk(null);
    if (!ask || ask.state !== stateRef.current || ask.silences !== silences) return;
    setZapSaved(ask.cut);
    handleCutSilences();
  }, [zapAsk, silences, handleCutSilences]);

  const handleZapKeep = useCallback(() => setZapAsk(null), []);

  const handleFixIssue = useCallback(() => {
    const stickerId = issue?.stickerId;
    if (stickerId) commit((prev) => moveStickerClear(prev, stickerId));
  }, [commit, issue]);

  // On a wide stage the phone gives the pads room (see the CSS), so opening them
  // morphs as Simple and Pro do.
  const handleEffects = useCallback((open: boolean) => withViewTransition(() => setEffectsOpen(open)), []);

  // The pads open inside More tools (Simple) or under the preview (Pro). Where they
  // fall below the edge of the panel or the page, they and the note under them
  // scroll into view: when they open, and when the stage switches to or from the boxes.
  useEffect(() => {
    if (!effectsOpen || TABBED) return;
    const pads = document.querySelector<HTMLElement>('.cd-pads');
    if (!pads) return;
    const end = (pads.nextElementSibling as HTMLElement | null) ?? pads;
    end.scrollIntoView({ block: 'nearest', behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [effectsOpen, mode]);

  const toggleDeckMode = useCallback(
    (next?: DeckMode) => {
      setDeckByKey(false);
      withViewTransition(() => setDeckMode((m) => next ?? (m === 'pro' ? 'simple' : 'pro')));
    },
    [],
  );

  /* ---------- Stage ---------- */

  const handleMode = useCallback((next: StageMode) => {
    if (next === 'crop') setIsPlaying(false);
    withViewTransition(() => setMode(next));
  }, []);

  const editCrops = useCallback(() => handleMode('crop'), [handleMode]);

  const handleCropChange = useCallback(
    (role: CropRole, rect: NormalizedRect, live: boolean) => {
      const key = role === 'cam' ? 'camRect' : role === 'hud' ? 'hudRect' : 'gameRect';
      const updater: StateUpdater = (prev) => ({ ...prev, [key]: rect });
      if (live) replace(updater);
      else tweak(`crop-${role}`, updater);
    },
    [replace, tweak],
  );

  // Moving a box by hand places it. Nothing else does: the editor finds no cameras.
  const handlePlaced = useCallback((role: CropRole, rect: NormalizedRect) => {
    if (role === 'game') return;
    const placed = { ...stateRef.current, [role === 'cam' ? 'camRect' : 'hudRect']: rect };
    setWall((w) => confirmBoxes(w, placed, role === 'cam' ? 'camera' : 'hud'));
  }, []);
  const missingBoxes = useMemo(() => boxesToPlace(state, wall), [state, wall]);

  const EditDialog = promptBase?.kind === 'prompt' ? PromptEdit : RemixDialog;
  function openProposal(kind: 'prompt' | 'remix' | 'templates') {
    if (!sourceUrl || !timelineReady()) return;
    setIsPlaying(false);
    setPromptBase({ kind, edit: state, url: sourceUrl, wall, time: playhead.get() });
  }

  const sourceAspect = sourceSize.w > 0 && sourceSize.h > 0 ? sourceSize.w / sourceSize.h : 16 / 9;

  /** Reset puts the frame back where this clip started: the sample's own framing, or centred. */
  const handleResetFraming = useCallback(
    () => commit((prev) => resetFraming(prev, sourceAspect, framingStart(isSample))),
    [commit, sourceAspect, isSample],
  );

  const handleDoneCropping = useCallback(() => {
    // Leaving with the boxes as they are says they are right.
    setWall((w) => confirmBoxes(w, stateRef.current));
    handleMode('preview');
    // The panel goes: focus returns to the layout it was opened for.
    requestAnimationFrame(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      document.querySelector<HTMLElement>('.cd-wall__card[aria-pressed="true"], .st-crop')?.focus({ preventScroll: true });
    });
  }, [handleMode]);

  // A proposal belongs to one source and one immutable history snapshot.
  // Close it on replacement, restored edits or any concurrent timeline change.
  useEffect(() => {
    if (promptBase && (promptBase.edit !== state || promptBase.url !== sourceUrl || promptBase.wall !== wall)) {
      setPromptBase(null);
    }
  }, [promptBase, state, sourceUrl, wall]);

  /* ---------- Review ---------- */

  const openReview = useCallback(() => {
    if (!timelineReady()) return;
    setIsPlaying(false);
    setMode('preview');
    setReviewOpen(true);
  }, []);
  const closeReview = useCallback(() => {
    setIsPlaying(false);
    setReviewOpen(false);
  }, []);

  /* ---------- Top bar ---------- */

  const handleAspect = useCallback(
    // The frame morphs in a view transition, so nothing animates its width.
    (aspect: OutputAspect) =>
      withViewTransition(() => commit((prev) => (prev.aspect === aspect ? prev : { ...prev, aspect }))),
    [commit],
  );
  const handleFps = useCallback(
    (fps: 30 | 60) => commit((prev) => (prev.fps === fps ? prev : { ...prev, fps })),
    [commit],
  );

  /* ---------- Format wall ---------- */

  // The pressed card is always the one the edit shows: after an edit, undo,
  // redo or a Pro layout, the wall follows the edit.
  useEffect(() => {
    setWall((w) => syncWallToState(w, state));
  }, [state]);

  const handleFocusFormat = useCallback(
    (id: FormatId) => {
      if (!timelineReady()) return;
      // The card already on show adds no undo step.
      if (formatOfState(stateRef.current) === id) return;
      // Focus moves first, so the card being left keeps its own size.
      const wall = focusCard(wallRef.current, id);
      const next = applyFormat(stateRef.current, wall, id);
      setWall((w) => focusCard(w, id));
      commit((prev) => applyFormat(prev, wall, id));
      // A camera layout is only right once its box is: go straight to placing it.
      const nextMode = boxesToPlace(next, wall).length ? 'crop' : 'preview';
      if (nextMode !== mode) handleMode(nextMode);
    },
    [commit, handleMode, mode],
  );

  /* ---------- Drag line ---------- */

  /** Idle, pressed (no change yet), or open: the drag's one undo step has been pushed. */
  const sizeDragRef = useRef<'idle' | 'armed' | 'open'>('idle');

  const handleSizeBegin = useCallback(() => {
    sizeDragRef.current = 'armed';
  }, []);

  const handleSizeDrag = useCallback(
    (value: number) => {
      if (sizeDragRef.current === 'idle') return;
      const key = sizeKeyOf(stateRef.current);
      if (!key || stateRef.current[key] === value) return;
      // The first real change opens the history entry, so a press without a move adds no undo step.
      if (sizeDragRef.current === 'armed') {
        beginChange();
        sizeDragRef.current = 'open';
      }
      replace((prev) => {
        const k = sizeKeyOf(prev);
        return !k || prev[k] === value ? prev : { ...prev, [k]: value };
      });
    },
    [beginChange, replace],
  );

  const handleSizeEnd = useCallback(() => {
    sizeDragRef.current = 'idle';
  }, []);

  /* ---------- Export ---------- */

  const handleExportMp4 = useCallback(
    async (includeCaptions: boolean, smaller = false) => {
      const load = sourceLoadRef.current;
      if (!load || exportAbortRef.current) return;
      const base = baseName(load.file);
      // The picked card makes the clip; a Pro layout no card makes goes out under the plain name.
      // The name says captioned only when captions are really burned in.
      const filesOf = (edit: QuickEditorState) =>
        createExportQueue(
          [formatOfState(edit)],
          base,
          includeCaptions && edit.captions.enabled && edit.captions.lines.length > 0,
          smaller,
        );
      let jobs = filesOf(stateRef.current);
      if (jobs.length === 0) return;
      setIsPlaying(false);
      // Sound that failed to read is never left out quietly: the creator is asked first, once per clip opened.
      const withoutSourceSound = silentOkRef.current === load.id;
      const askAboutSound = (read: SourceAudio | undefined) => {
        const problem = read && !withoutSourceSound ? sourceAudioProblem(read) : null;
        if (problem) setQuestion({ kind: 'silent', loadId: load.id, includeCaptions, smaller, problem });
        return problem !== null;
      };
      if (askAboutSound(load.read)) return;
      setExportError(null);
      setExportCancelled(false);
      setExportResults({});
      setDownloadedAt({});
      setExportJobs(jobs);
      setExportThumbs(drawFileStills(stateRef.current, syncWallToState(wallRef.current, stateRef.current), jobs));
      setExportProgress({ phase: 'preparing', percent: 1, frame: 0, totalFrames: 1 });
      withViewTransition(() => setExportModalOpen(true));

      const controller = new AbortController();
      exportAbortRef.current = controller;
      const isAbort = (err: unknown) => err instanceof DOMException && err.name === 'AbortError';
      const stopped = (note: string, byPerson: boolean) => {
        jobs = cancelQueue(jobs);
        setExportJobs(jobs);
        setExportCancelled(byPerson);
        setExportError(note);
      };
      let audio: SourceAudio;
      let edit: QuickEditorState;
      let wall: WallState;
      try {
        // Waits until this clip's sound is read, so it goes out with its own sound (or none when it has none).
        audio = await load.audio;
        if (load.id !== loadIdRef.current) throw new Error('The clip changed before the video started. Nothing was saved.');
        // Read failed while the export waited: the export window goes, and the question comes up instead.
        if (!controller.signal.aborted && askAboutSound(audio)) {
          exportAbortRef.current = null;
          setExportJobs([]);
          withViewTransition(() => setExportModalOpen(false));
          return;
        }
        if (timelineLoadRef.current !== load.id) throw new Error('The clip is still loading. Nothing was saved. Try again in a moment.');
        if (controller.signal.aborted) throw new DOMException('Export cancelled', 'AbortError');
        // The edit, the wall and the music are read once, here: every file is this one edit, and a bed
        // imported during the wait goes out with its own sound.
        edit = stateRef.current;
        // The wall catches up with the edit in an effect, so it is brought in step here.
        wall = syncWallToState(wallRef.current, edit);
      } catch (err) {
        stopped(isAbort(err) ? 'Nothing was saved. Your edit is still here.' : exportProblem(err), isAbort(err));
        exportAbortRef.current = null;
        return;
      }
      jobs = filesOf(edit);
      setExportJobs(jobs);
      setExportThumbs(drawFileStills(edit, wall, jobs));
      setExportHasCam(
        jobs.some((j) =>
          j.id === null ? isStackedLayout(edit.layoutMode) || edit.layoutMode === 'pip_corner' : FORMATS.find((f) => f.id === j.id)!.needsCam,
        ),
      );
      const music = (edit.audio.music && musicBuffersRef.current.get(edit.audio.music.id)) ?? null;

      // One file at a time, in wall order.
      for (let job = nextJob(jobs); job; job = nextJob(jobs)) {
        const { fileName } = job;
        jobs = setJobStatus(jobs, fileName, 'running');
        setExportJobs(jobs);
        setExportProgress({ phase: 'preparing', percent: 1, frame: 0, totalFrames: 1 });
        try {
          const result = await exportEditedMp4(load.file, audio, jobState(edit, wall, job.id), {
            includeCaptions,
            smaller,
            canPickFont,
            musicBuffer: music,
            onProgress: setExportProgress,
            signal: controller.signal,
            withoutSourceSound,
          });
          setExportResults((prev) => ({ ...prev, [fileName]: result }));
          jobs = setJobStatus(jobs, fileName, 'done');
          setExportJobs(jobs);
        } catch (err) {
          if (isAbort(err)) {
            // The running file is dropped and the rest never start; finished files stay downloadable.
            const made = jobs.filter((j) => j.status === 'done').length;
            stopped(
              made === 0
                ? 'Nothing was saved. Your edit is still here.'
                : `${made === 1 ? 'The finished file is' : `The ${made} finished files are`} still here; the rest were not made.`,
              true,
            );
            break;
          }
          // One file failing does not stop the others.
          jobs = setJobStatus(jobs, fileName, 'failed', exportProblem(err));
          setExportJobs(jobs);
        }
      }
      exportAbortRef.current = null;
    },
    [drawFileStills, canPickFont],
  );

  const exportMp4 = useCallback(
    (includeCaptions: boolean, smaller?: boolean) => void handleExportMp4(includeCaptions, smaller),
    [handleExportMp4],
  );

  /** Make from Review: the review closes and the export's own dialog takes over. */
  const makeFromReview = useCallback(
    (includeCaptions: boolean, smaller?: boolean) => {
      setReviewOpen(false);
      exportMp4(includeCaptions, smaller);
    },
    [exportMp4],
  );

  // The formats change only the picture, never the caption timing, so one subtitle file fits every card.
  const handleExportSubtitles = useCallback(
    (format: 'srt' | 'vtt') => {
      const { captions } = stateRef.current;
      const content =
        format === 'srt'
          ? serializeSrt(captions.lines, captions.profanityMask)
          : serializeVtt(captions.lines, captions.profanityMask);
      downloadBlob(new Blob([content], { type: 'text/plain;charset=utf-8' }), `${baseName(sourceFile)}.${format}`);
    },
    [sourceFile],
  );

  const cancelExport = useCallback(() => exportAbortRef.current?.abort(), []);
  const closeReceipt = useCallback(() => {
    nextLookRef.current = null;
    withViewTransition(() => setExportModalOpen(false));
  }, []);
  const handleDownload = useCallback(
    (fileName: string) => {
      const result = exportResults[fileName];
      if (!result) return;
      downloadBlob(result.blob, fileName);
      setDownloadedAt((prev) => ({ ...prev, [fileName]: Date.now() }));
    },
    [exportResults],
  );

  /* ---------- Keyboard ---------- */

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (e.defaultPrevented || e.isComposing || document.querySelector('dialog[open]')) return;
      // Sliders have no text undo stack. Leave native text editing untouched.
      const redoKey = e.ctrlKey && !e.shiftKey && e.key.toLowerCase() === 'y';
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (redoKey || e.key.toLowerCase() === 'z') &&
          sourceFile && !target?.isContentEditable && tag !== 'TEXTAREA' && tag !== 'SELECT' &&
          (tag !== 'INPUT' || target?.matches('input[type=range]'))) {
        e.preventDefault();
        if (redoKey || e.shiftKey) redo();
        else undo();
        return;
      }
      // Seeking leaves focus on the timeline range. Keep editor shortcuts active there.
      if ((tag === 'INPUT' && !target?.matches('input.st-seek')) || tag === 'TEXTAREA' || tag === 'SELECT' || target?.isContentEditable) return;
      if (!sourceFile || e.ctrlKey || e.metaKey || e.altKey) return;
      const key = e.key.toLowerCase();
      if (e.code === 'Space') {
        if (target?.closest('button, a, [role="slider"], [role="tab"], [role="menuitem"], [role="switch"]')) return;
        e.preventDefault();
        togglePlay();
      } else if (!singleKeysOn()) {
        return;
      } else if (PAD_KEYS[key] && (deckMode === 'pro' || effectsOpen)) {
        e.preventDefault();
        if (!e.repeat) handlePad(PAD_KEYS[key]);
      } else if (key === 'p') {
        e.preventDefault();
        // A shortcut swaps at once: no view transition on a keyboard action.
        setDeckByKey(true);
        setDeckMode((m) => (m === 'pro' ? 'simple' : 'pro'));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sourceFile, undo, redo, togglePlay, handlePad, deckMode, effectsOpen]);

  // The button that opened or closed Pro leaves with it, so focus moves to the one that undoes it.
  const deckShown = useRef(deckMode);
  useEffect(() => {
    if (deckShown.current === deckMode) return;
    deckShown.current = deckMode;
    if (document.activeElement && document.activeElement !== document.body) return;
    document.querySelector<HTMLElement>('[aria-keyshortcuts="P"]')?.focus();
  }, [deckMode]);

  useEffect(() => showTiltupTab(), []);
  useEffect(showKeyHints, []);

  // Asked as the page opens, so a browser that can't make the file says so before the work, not at Make.
  useEffect(() => {
    let left = false;
    void canMakeMp4().then((can) => {
      if (!left) setMp4Supported(can);
    });
    // The mix most clips have. The open clip's own mix is checked above; no answer is not a no.
    void aacRate(2, 48000, 'high')
      .then((high) => high ?? aacRate(2, 48000, 'medium'))
      .then((rate) => {
        if (!left) setSoundSupported(rate !== undefined);
      })
      .catch(() => {});
    return () => {
      left = true;
    };
  }, []);

  /* ---------- Inspector tabs ---------- */

  // The Pro panel fades at the side that has more to scroll to.
  const panelRef = useRef<HTMLDivElement | null>(null);
  useScrollFade(panelRef, 'y', deckMode === 'pro' && Boolean(sourceFile));

  const tabIndex = INSPECTOR_TABS.findIndex(([id]) => id === activeTab);

  const moveTab = (e: ReactKeyboardEvent) => {
    const delta = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!delta) return;
    e.preventDefault();
    const [next] = INSPECTOR_TABS[(tabIndex + delta + INSPECTOR_TABS.length) % INSPECTOR_TABS.length];
    setActiveTab(next);
    document.getElementById(`qe-tab-${next}`)?.focus();
  };

  const stacked = isStackedLayout(state.layoutMode);
  const pro = deckMode === 'pro';
  const restoreEdited = restoreOffer !== null && editedSinceLoad();

  /** The creator said yes to the open question. */
  const answerQuestion = () => {
    const asked = question;
    setQuestion(null);
    if (!asked) return;
    if (asked.kind === 'fresh') startFreshNow();
    else if (asked.kind === 'missing') asked.use();
    else if (asked.kind === 'replace') asked.open();
    else if (asked.kind === 'over') {
      if (!saveSession || asked.loadId !== loadIdRef.current) return;
      const own = saveSession;
      void saveAt({ ...asked.kept, loadId: asked.loadId }).then((why) => { if (why === 'other') void askToReplace(own, true); });
    }
    else if (asked.kind === 'speech') {
      if (asked.loadId === sourceLoadRef.current?.id) void handleAutoCaptions(true, captionForRef.current);
    }
    // Only for the clip it was asked about, and only until another clip opens.
    else if (asked.loadId === sourceLoadRef.current?.id) {
      silentOkRef.current = asked.loadId;
      void handleExportMp4(asked.includeCaptions, asked.smaller);
    }
  };
  /** The safe answer. A damaged video that won't be used is closed again. */
  const declineQuestion = () => {
    setQuestion(null);
    if (question?.kind === 'speech') captionForRef.current = null;
    if (question?.kind === 'missing' && question.loadId === loadIdRef.current) rejectVideo(null);
  };
  const shownFormat = formatOfState(state);
  const checking = Boolean(sourceFile) && !timelineReady();
  // Focus lands on Play, not the page: the clip is ready to watch. Only from the page, the drop
  // zone, or Review once the finished screen hands focus back to it: focus the creator put on
  // another control stays there, or comes back once its part of the screen is no longer held,
  // and nothing scrolls.
  const heldFocusRef = useRef<Element | null>(null);
  useLayoutEffect(() => {
    // A held control loses focus after this runs, so a later pass finds only the page.
    if (checking && document.activeElement !== document.body) heldFocusRef.current = document.activeElement;
  }, [checking, sourceUrl]);
  useEffect(() => {
    if (checking || !sourceUrl) return;
    const held = heldFocusRef.current;
    heldFocusRef.current = null;
    const passing = (el: Element | null) => !el || el === document.body || Boolean(el.closest('.cd-empty, .st-review-btn, dialog'));
    if (!passing(document.activeElement)) return;
    const back = held instanceof HTMLElement && held.isConnected && !passing(held) ? held : null;
    (back ?? document.querySelector<HTMLButtonElement>('.cd-play'))?.focus({ preventScroll: true });
  }, [checking, sourceUrl]);
  const backdrop = !sourceFile ? 'none' : isSample ? 'sample' : 'file';

  return {
    EditDialog,
    activeTab,
    addMusicFile,
    answerQuestion,
    applied,
    attachVideo,
    autoCaptions,
    backdrop,
    beats,
    beatsOut,
    beginChange,
    calloutLabel,
    cancelExport,
    cannotMake,
    captionEdit,
    captionStatus,
    checking,
    chooseFile,
    closeReceipt,
    closeReview,
    commit,
    deadAir,
    deckByKey,
    deckMode,
    deckNote,
    declineQuestion,
    downloadedAt,
    dropFile,
    editCrops,
    effectTarget,
    effectiveSilenceDb,
    effectsOpen,
    errorBanner,
    exportCancelled,
    exportError,
    exportHasCam,
    exportJobs,
    exportModalOpen,
    exportProgress,
    exportResults,
    exportThumbs,
    fileInputRef,
    fontNews,
    frameKey,
    guide,
    handleAddEffect,
    handleAddHook,
    handleAddStickerFile,
    handleApplyTrim,
    handleApplyVibe,
    handleAspect,
    handleCaptions,
    handleCropChange,
    handleCutSilences,
    handleDelete,
    handleDoneCropping,
    handleDownload,
    handleEffects,
    handleExportSubtitles,
    handleFixIssue,
    handleFocusFormat,
    handleFps,
    handleHook,
    openFile,
    handleLoadedMetadata,
    handleMode,
    handlePad,
    handlePickUp,
    handlePlaced,
    handleRemoveHook,
    handleRemoveMusic,
    handleRemoveSpark,
    handleResetFraming,
    handleSaveEmote,
    handleSeek,
    handleSizeBegin,
    handleSizeDrag,
    handleSizeEnd,
    handleSplit,
    handleStartFresh,
    handleVideoError,
    handleVideoFrame,
    handleZap,
    handleZapCut,
    handleZapKeep,
    importSubtitles,
    isPlaying,
    isSample,
    issue,
    lastTweakRef,
    loadSample,
    lostFonts,
    lostStickers,
    removeSticker,
    slowFile,
    stopChoice,
    makeFromReview,
    missingBoxes,
    mode,
    moveTab,
    musicNotSaved,
    newerEdit,
    nextClip,
    openProposal,
    openReview,
    padFlash,
    panelRef,
    playhead,
    presets,
    previewCanvasRef,
    pro,
    promptBase,
    question,
    rawSilences,
    redo,
    removeAtPlayhead,
    replace,
    restoreEdited,
    restoreOffer,
    retryFonts,
    reviewOpen,
    sampleLoading,
    saveSession,
    deleteEdit,
    deleteAllEdits,
    savedWith,
    saveFailed,
    saveTrouble,
    keepThisEdit,
    setActiveTab,
    setApplied,
    setCalloutLabel,
    setEffectTarget,
    setEffectsOpen,
    setGuide,
    setHistory,
    setIsPlaying,
    setMode,
    setPresets,
    setPromptBase,
    setReviewOpen,
    setSilenceDb,
    setSilencePadMs,
    setTrimEndInput,
    setTrimStartInput,
    setWall,
    shownFormat,
    silencePadMs,
    silences,
    silencesNow,
    silencesReady,
    sourceAspect,
    sourceAudio,
    sourceFile,
    sourceRate,
    sourceSize,
    sourceSound,
    sourceUrl,
    sparks,
    stacked,
    startWarning,
    state,
    stateRef,
    stickerLoads,
    stickersMapRef,
    tabIndex,
    timelineReady,
    toggleDeckMode,
    togglePlay,
    trimEndInput,
    trimStartInput,
    tweak,
    undo,
    videoEl,
    view,
    wall,
    wallRef,
    musicBuffer,
    waveformBars,
    zapPair,
    zapQuestion,
    zapSaved,
    setErrorBanner,
    videoRef,
    handleExportMp4,
    mp4Supported,
    isPlayingRef,
    loadIdRef,
    setExportModalOpen,
    history,
    unsaved,
  };
}

export type Editor = ReturnType<typeof useQuickEditor>;

/** Whether this browser can play the file, asked without touching the clip that is open. It takes as long as it takes: `signal` stops it. */
function playable(file: File, signal: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    const done = (ok: boolean) => {
      signal.removeEventListener('abort', stop);
      video.onloadedmetadata = video.onerror = null;
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(url);
      resolve(ok);
    };
    const stop = () => done(false);
    signal.addEventListener('abort', stop);
    // The sound alone may play with nothing said. Safari can be a moment late with a good picture.
    video.onloadedmetadata = () => {
      if (video.videoWidth) done(true);
      else void pictured(video).then(() => { if (!signal.aborted) done(video.videoWidth > 0); });
    };
    video.onerror = () => done(false);
    video.preload = 'metadata';
    video.src = url;
  });
}

export default function QuickEditor() {
  const {
    lostStickers,
    removeSticker,
    slowFile,
    stopChoice,
    EditDialog,
    activeTab,
    addMusicFile,
    answerQuestion,
    applied,
    attachVideo,
    autoCaptions,
    backdrop,
    beats,
    beatsOut,
    beginChange,
    calloutLabel,
    cancelExport,
    cannotMake,
    captionStatus,
    checking,
    chooseFile,
    closeReceipt,
    closeReview,
    commit,
    deadAir,
    deckByKey,
    deckMode,
    deckNote,
    declineQuestion,
    downloadedAt,
    dropFile,
    editCrops,
    effectTarget,
    effectiveSilenceDb,
    effectsOpen,
    errorBanner,
    exportCancelled,
    exportError,
    exportHasCam,
    exportJobs,
    exportModalOpen,
    exportProgress,
    exportResults,
    exportThumbs,
    fileInputRef,
    fontNews,
    frameKey,
    guide,
    handleAddEffect,
    handleAddHook,
    handleAddStickerFile,
    handleApplyTrim,
    handleApplyVibe,
    handleAspect,
    handleCaptions,
    handleCropChange,
    handleCutSilences,
    handleDelete,
    handleDoneCropping,
    handleDownload,
    handleEffects,
    handleExportSubtitles,
    handleFixIssue,
    handleFocusFormat,
    handleFps,
    handleHook,
    openFile,
    handleLoadedMetadata,
    handleMode,
    handlePad,
    handlePickUp,
    handlePlaced,
    handleRemoveHook,
    handleRemoveMusic,
    handleRemoveSpark,
    handleResetFraming,
    handleSaveEmote,
    handleSeek,
    handleSizeBegin,
    handleSizeDrag,
    handleSizeEnd,
    handleSplit,
    handleStartFresh,
    handleVideoError,
    handleVideoFrame,
    handleZap,
    handleZapCut,
    handleZapKeep,
    history,
    importSubtitles,
    isPlaying,
    isSample,
    issue,
    lastTweakRef,
    loadSample,
    makeFromReview,
    missingBoxes,
    mode,
    moveTab,
    musicNotSaved,
    newerEdit,
    nextClip,
    openProposal,
    openReview,
    padFlash,
    panelRef,
    playhead,
    presets,
    previewCanvasRef,
    pro,
    promptBase,
    question,
    rawSilences,
    redo,
    removeAtPlayhead,
    replace,
    restoreEdited,
    restoreOffer,
    retryFonts,
    reviewOpen,
    sampleLoading,
    saveTrouble,
    keepThisEdit,
    setActiveTab,
    setApplied,
    setCalloutLabel,
    setEffectTarget,
    setEffectsOpen,
    setGuide,
    setHistory,
    setIsPlaying,
    setMode,
    setPresets,
    setPromptBase,
    setReviewOpen,
    setSilenceDb,
    setSilencePadMs,
    setTrimEndInput,
    setTrimStartInput,
    setWall,
    shownFormat,
    silencePadMs,
    silences,
    sourceAspect,
    sourceAudio,
    sourceFile,
    sourceSize,
    sourceSound,
    sourceUrl,
    sparks,
    stacked,
    startWarning,
    state,
    stateRef,
    stickerLoads,
    stickersMapRef,
    tabIndex,
    timelineReady,
    toggleDeckMode,
    togglePlay,
    trimEndInput,
    trimStartInput,
    tweak,
    undo,
    videoEl,
    view,
    wall,
    wallRef,
    waveformBars,
    zapPair,
    zapQuestion,
    zapSaved,
  } = useQuickEditor(undefined, undefined, false);

  const beatDeck = (
    <BeatDeck
      playhead={playhead}
      state={state}
      waveformBars={waveformBars}
      silences={silences}
      beats={beatsOut}
      sparks={sparks}
      isPlaying={isPlaying}
      showStrip={false}
      showPads={pro || effectsOpen}
      flash={padFlash}
      note={deckNote}
      zapPair={zapPair}
      effectsOpen={effectsOpen}
      onEffects={handleEffects}
      onTogglePlay={togglePlay}
      onSeek={handleSeek}
      onPad={handlePad}
      onRemoveSpark={handleRemoveSpark}
    />
  );

  return (
    <>
      <div
        className="qe-shell st-app"
        data-has-source={sourceFile ? 'true' : 'false'}
        data-deck={deckMode}
        data-instant={deckByKey ? 'true' : undefined}
        data-backdrop={backdrop}
        data-mode={mode}
        data-source-hidden={sourceFile && !view.source && mode !== 'crop' ? true : undefined}
        data-inspector-hidden={sourceFile && !view.inspector ? true : undefined}
        style={{ '--tu-scale': view.scale / 100, '--tu-ratio': state.aspect === '9:16' ? 9/16 : state.aspect === '1:1' ? 1 : 16/9 } as CSSProperties}
      >
        <EditorTopBar
          hasSource={Boolean(sourceFile)}
          fileName={sourceFile?.name ?? ''}
          isSample={isSample}
          canUndo={history.past.length > 0}
          canRedo={history.future.length > 0}
          onUndo={undo}
          onRedo={redo}
          onReview={openReview}
          onDescribe={() => openProposal('prompt')}
          onTemplates={() => openProposal('templates')}
          canPreview={timelineReady() && !!sourceUrl}
          workspace={<WorkspaceControls view={view} cropping={mode === 'crop'}
            output={timelineReady() ? state.aspect + ' · ' + totalOutputDuration(state).toFixed(1) + ' s' : undefined} />}
        />

        {!cannotMake && !startWarning ? null : (
          <p className="qe-error cd-support" role="status">
            {cannotMake || startWarning}
          </p>
        )}
        {/* Nothing can be edited until the clip's length is known, so the screen says so and holds its controls. */}
        <p id="st-checking" className="st-checking" role="status">{checking ? 'Checking the video…' : ''}</p>
        {applied && applied.past === history.past && (
          <div className="st-applied">
            <span role="status" title={applied.text}>Applied · {applied.text}</span>
            <button type="button" aria-label="Revert applied changes" onClick={undo}>Undo</button>
          </div>
        )}
        <EngineNotices sound={sourceSound} saveTrouble={saveTrouble} onSave={keepThisEdit} newerEdit={newerEdit} font={fontNews.problem} onFont={retryFonts}
          slow={slowFile} onStay={stopChoice} stickers={lostStickers} onSticker={handleAddStickerFile} onDropSticker={removeSticker} />

        <input
          ref={fileInputRef}
          type="file"
          accept="video/*"
          hidden
          onChange={(e) => {
            const picked = e.target.files?.[0];
            if (picked) openFile(picked);
            e.target.value = '';
          }}
        />

        {!sourceFile ? (
          <Dropzone
            sampleLoading={sampleLoading}
            error={errorBanner}
            onChooseFile={chooseFile}
            onDropFile={dropFile}
            onLoadSample={loadSample}
          />
        ) : (
          <>
            <SourceVideo
              ref={attachVideo}
              src={sourceUrl ?? undefined}
              onLoadedMetadata={handleLoadedMetadata}
              onError={handleVideoError}
              onLoadedData={handleVideoFrame}
              onSeeked={handleVideoFrame}
            />

            {/* Review, playback and trim are adjacent in the keyboard path. */}
            {!pro ? (
              <StageTimeline
                ready={timelineReady()}
                playhead={playhead}
                state={state}
                sourceUrl={sourceUrl}
                isPlaying={isPlaying}
                onTogglePlay={togglePlay}
                onSplit={handleSplit}
                onRemove={removeAtPlayhead}
                onProTimeline={() => toggleDeckMode()}
                onSeek={handleSeek}
                onPause={() => setIsPlaying(false)}
                replace={replace}
                beginChange={beginChange}
              />
            ) : null}

            <main className="cd-main st-desk" {...heldWhile(checking)}>
              {mode === 'crop' ? (
                <StageCropPanel
                  missing={missingBoxes}
                  onDone={handleDoneCropping}
                  tools={<RememberStreamer state={state} onPresetsChange={setPresets} />}
                >
                  <SourceCropStage
                    videoEl={videoEl}
                    frameKey={frameKey}
                    camRect={state.camRect}
                    gameRect={state.gameRect}
                    hudRect={stacked ? state.hudRect : null}
                    showCamBox={stacked || state.layoutMode === 'pip_corner'}
                    showCutAway={state.layoutMode !== 'blur_fit'}
                    onBeginChange={beginChange}
                    onChange={handleCropChange}
                    onPlaced={handlePlaced}
                  />
                </StageCropPanel>
              ) : view.source ? (
                <StageSource
                  fileName={sourceFile?.name}
                  videoEl={videoEl}
                  playhead={playhead}
                  state={state}
                  sourceWidth={sourceSize.w}
                  sourceHeight={sourceSize.h}
                  askCamera={missingBoxes.includes('camera')}
                  onBeginChange={beginChange}
                  onCropChange={handleCropChange}
                  onPlaced={handlePlaced}
                  onReset={handleResetFraming}
                  onReplace={chooseFile}
                />
              ) : null}

              <PreviewStage
                guide={guide}
                issue={issue}
                onFixIssue={issue?.stickerId ? handleFixIssue : null}
                aspect={state.aspect}
                onEnlarge={openReview}
                overlay={
                  // Simple sets the camera's height with its slider; the drag line stays a Pro tool.
                  pro && shownFormat ? (
                    <DragLine
                      state={state}
                      focused={shownFormat}
                      onBegin={handleSizeBegin}
                      onDrag={handleSizeDrag}
                      onEnd={handleSizeEnd}
                    />
                  ) : null
                }
                below={
                  // One rail: beside the preview on a wide desk, under it on a narrow one.
                  pro ? (
                    <div className="st-rail">
                      {beatDeck}
                    </div>
                  ) : null
                }
              >
                <canvas ref={previewCanvasRef} className="qe-preview-canvas" role="img" aria-label="Preview of the edit" />
              </PreviewStage>

              {pro ? (
                <aside className="qe-inspector st-card st-pro" aria-label="Edit">
                  {restoreOffer ? (
                    <div className="qe-inspector__prompt">
                      <SavedEditPrompt edited={restoreEdited} onPickUp={handlePickUp} onStartFresh={handleStartFresh} />
                    </div>
                  ) : null}
                  <div className="qe-output">
                    <Segmented label="Output shape" options={ASPECTS} value={state.aspect} onChange={handleAspect} size="sm" />
                    <Segmented label="Frame rate" options={RATES} value={state.fps} onChange={handleFps} size="sm" />
                  </div>
                  <div
                    className="qe-tabs"
                    role="tablist"
                    aria-label="Edit"
                    style={{ '--qe-tab-index': tabIndex, '--qe-tab-count': INSPECTOR_TABS.length } as CSSProperties}
                    onKeyDown={moveTab}
                  >
                    {INSPECTOR_TABS.map(([id, label]) => (
                      <button
                        key={id}
                        id={`qe-tab-${id}`}
                        type="button"
                        role="tab"
                        className="qe-tab"
                        aria-selected={activeTab === id}
                        aria-controls="qe-panel"
                        tabIndex={activeTab === id ? 0 : -1}
                        onClick={() => setActiveTab(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>

                  <div ref={panelRef} className="qe-panel" id="qe-panel" role="tabpanel" aria-labelledby={`qe-tab-${activeTab}`}>
                    {activeTab === 'layout' ? (
                      <LayoutPanel
                        state={state}
                        commit={commit}
                        tweak={tweak}
                        playhead={playhead}
                        presets={presets}
                        cardSizes={wall.sizes}
                        onPresetsChange={setPresets}
                        onAddStickerFile={handleAddStickerFile}
                        onEditCrops={editCrops}
                        onSaveEmote={handleSaveEmote}
                      />
                    ) : null}
                    {activeTab === 'captions' ? (
                      <CaptionsPanel
                        state={state}
                        commit={commit}
                        tweak={tweak}
                        playhead={playhead}
                        captionStatus={captionStatus}
                        onAutoCaptions={autoCaptions}
                        onImportSubtitles={importSubtitles}
                        onSeek={handleSeek}
                      />
                    ) : null}
                    {activeTab === 'effects' ? (
                      <EffectsPanel
                        state={state}
                        commit={commit}
                        tweak={tweak}
                        playhead={playhead}
                        effectTarget={effectTarget}
                        onEffectTarget={setEffectTarget}
                        calloutLabel={calloutLabel}
                        onCalloutLabel={setCalloutLabel}
                        onApplyVibe={handleApplyVibe}
                        onAddEffect={handleAddEffect}
                        trimStart={trimStartInput}
                        trimEnd={trimEndInput}
                        onTrimStart={setTrimStartInput}
                        onTrimEnd={setTrimEndInput}
                        onApplyTrim={handleApplyTrim}
                      />
                    ) : null}
                    {activeTab === 'audio' ? (
                      <AudioPanel
                        state={state}
                        commit={commit}
                        tweak={tweak}
                        playhead={playhead}
                        onAddMusicFile={addMusicFile}
                        onRemoveMusic={handleRemoveMusic}
                      />
                    ) : null}
                  </div>
                </aside>
              ) : (
                <StageInspector
                  key={sourceUrl}
                  ready={timelineReady()}
                  state={state}
                  sourceAspect={sourceAspect}
                  isSample={isSample}
                  playhead={playhead}
                  commit={commit}
                  tweak={tweak}
                  onAspect={handleAspect}
                  onDescribe={() => openProposal('prompt')}
                  onRemix={() => openProposal('remix')}
                  restoreOffered={restoreOffer !== null}
                  restoreEdited={restoreEdited}
                  onPickUp={handlePickUp}
                  onStartFresh={handleStartFresh}
                  notice={musicNotSaved && state.audio.music === null ? 'Your music wasn’t saved. Add it again.' : null}
                  onAdjustBoxes={editCrops}
                  missing={missingBoxes}
                  adjusting={mode === 'crop'}
                  layouts={
                    <FormatWall state={state} wall={wall} videoEl={videoEl} playhead={playhead}
                      stickersMap={stickersMapRef.current} stickerLoads={stickerLoads}
                      sourceAspect={sourceAspect} disabled={!timelineReady()} onFocus={handleFocusFormat} />
                  }
                  onEffects={setEffectsOpen}
                  tools={(part) => (
                    <>
                      <Loadout
                        state={state}
                        part={part}
                        commit={commit}
                        playhead={playhead}
                        effectsOpen={effectsOpen}
                        hasSound={Boolean(sourceAudio)}
                        deadAir={deadAir}
                        zapSaved={zapSaved}
                        zapAsk={zapQuestion}
                        captionStatus={captionStatus}
                        onZap={handleZap}
                        onZapCut={handleZapCut}
                        onZapKeep={handleZapKeep}
                        onCaptions={handleCaptions}
                        onImportSubtitles={importSubtitles}
                        onHook={handleHook}
                        onVibe={handleApplyVibe}
                        onEffects={handleEffects}
                        restoreOffered={false}
                        restoreEdited={false}
                        musicNotSaved={false}
                        onPickUp={handlePickUp}
                        onStartFresh={handleStartFresh}
                      />
                      {!part || part === 'effects' ? (
                        <>
                          {beatDeck}
                          <SwitchRow
                            label="Screen guide"
                            hint="Dashed areas on the preview show roughly where short-video apps put buttons and text. Not in the file."
                            checked={guide}
                            onChange={setGuide}
                          />
                        </>
                      ) : null}
                    </>
                  )}
                />
              )}
            </main>

            {pro ? (
              <footer className="cd-drawer st-drawer" {...heldWhile(checking)}>
                <button
                  type="button"
                  className="cd-drawer__bar"
                  aria-expanded
                  aria-controls="cd-lanes"
                  aria-keyshortcuts="P"
                  onClick={() => toggleDeckMode()}
                >
                  <DeckIcon name="down" />
                  <b>Pro timeline</b>
                  <small>Close to go back to trim and playback</small>
                  <kbd>P</kbd>
                </button>
                <div id="cd-lanes" className="cd-lanes">
                  <EditorTimeline
                    playhead={playhead}
                    state={state}
                    waveformBars={waveformBars}
                    silences={silences}
                    beats={beats}
                    isPlaying={isPlaying}
                    canAddHook={Boolean(sourceAudio)}
                    silenceDb={effectiveSilenceDb}
                    silencePadMs={silencePadMs}
                    onSilenceDb={setSilenceDb}
                    onSilencePadMs={setSilencePadMs}
                    onTogglePlay={togglePlay}
                    onSeek={handleSeek}
                    onSplit={handleSplit}
                    onDelete={handleDelete}
                    onCutSilences={handleCutSilences}
                    onAddHook={handleAddHook}
                    onRemoveHook={handleRemoveHook}
                    commit={commit}
                    replace={replace}
                    beginChange={beginChange}
                  />
                </div>
              </footer>
            ) : null}

            {errorBanner ? (
              <p className="qe-error st-toast" role="alert">
                {errorBanner}
              </p>
            ) : null}
          </>
        )}
      </div>

      {promptBase && promptBase.edit === state && promptBase.url === sourceUrl && promptBase.wall === wall && (
        <EditDialog
          templates={promptBase.kind === 'templates'}
          hasAudio={Boolean(sourceAudio)}
          rawSilences={rawSilences}
          state={state}
          wall={wall}
          sourceAspect={sourceAspect}
          sourceUrl={sourceUrl}
          time={promptBase.time}
          stickers={stickersMapRef.current}
          onClose={() => setPromptBase(null)}
          onApply={(base, next, changes?: readonly string[]) => {
            setPromptBase(null);
            if (!timelineReady() || base !== stateRef.current || promptBase.wall !== wallRef.current) return;
                  setMode('preview');
            if (next === base) return;
            const result = pushHistoryState(history, next);
            const detail = changes?.join(' · ') || (promptBase.kind === 'templates' ? 'Template' : promptBase.kind === 'remix' ? 'Remix' : 'Edit');
            lastTweakRef.current = null;
            setHistory(prev => prev === history ? result : prev);
            setApplied({ past: result.past, text: detail });
            if (promptBase.kind !== 'prompt') playhead.set(0);
          }}
        />
      )}

      <StageReview
        open={reviewOpen && Boolean(sourceFile)}
        state={state}
        previewRef={previewCanvasRef}
        videoEl={videoEl}
        playhead={playhead}
        isPlaying={isPlaying}
        isSample={isSample}
        fileName={sourceFile?.name ?? ''}
        cannotMake={cannotMake}
        missing={missingBoxes}
        issue={issue}
        onFixIssue={issue?.stickerId ? handleFixIssue : null}
        onPlace={() => {
          setReviewOpen(false);
          handleMode('crop');
        }}
        onConfirm={() => setWall((w) => confirmBoxes(w, stateRef.current))}
        trackInfo={sourceSound?.kind === 'sound' && state.segments.some((s) => !s.muted) ? sourceSound.trackInfo : undefined}
        onTogglePlay={togglePlay}
        onSeek={handleSeek}
        onClose={closeReview}
        onMake={makeFromReview}
        onSubtitles={handleExportSubtitles}
      />

      <ExportReceipt
        open={exportModalOpen}
        sampleCredit={import.meta.env.MODE === 'showcase' && sourceFile ? demoFraming.get(sourceFile)?.credit : undefined}
        jobs={exportJobs}
        fps={state.fps}
        picture={getOutputDimensions(state.aspect)}
        thumbs={exportThumbs}
        progress={exportProgress}
        results={exportResults}
        error={exportError}
        cancelled={exportCancelled}
        downloadedAt={downloadedAt}
        hasCam={exportHasCam}
        onCancel={cancelExport}
        onClose={closeReceipt}
        onDownload={handleDownload}
        onSaveEmote={handleSaveEmote}
        onNext={nextClip}
      />

      <ConfirmDialog
        name={`qe-confirm-${question?.kind ?? 'closed'}`}
        {...(question ? questionCopy(question, restoreEdited) : { title: null, body: '', cancelLabel: '', confirmLabel: '' })}
        onCancel={declineQuestion}
        onConfirm={answerQuestion}
      />
    </>
  );
}
