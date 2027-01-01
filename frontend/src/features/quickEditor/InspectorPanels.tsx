import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import { WorkspaceIcon } from '../../components/workspace/WorkspaceIcon';
import type { AutoCaptionStatus } from './autoCaptions';
import { captioning } from './captionNews';
import { SPEECH_MODEL } from './speechModel';
import {
  DEFAULT_HUD_RECT,
  NEUTRAL_ADJUST,
  SPEAKER_COLORS,
  applyChannelPreset,
  channelPresetFrom,
  channelPresetsStorage,
  followFreezes,
  cutOutputRanges,
  isHookSegment,
  isStackedLayout,
  nextEditorId,
  retimeEditedLine,
} from './model';
import type {
  CaptionLine,
  CaptionStyle,
  ChannelLayoutPreset,
  ColorLook,
  EffectTarget,
  LayoutMode,
  PictureAdjust,
  QuickEditorState,
  VibeBundleId,
  VoiceFxId,
} from './model';
import type { StateUpdater } from './EditorTimeline';
import { layoutName, withCardSize } from './formats';
import type { WallState } from './formats';
import type { PlayheadStore } from './playhead';
import { playPreviewSfx } from './audioEngine';
import { highlightOf } from './colour';
import { CAPTION_ROWS, LOOK_ROWS } from './fx/catalog';
import { EFFECT_LABELS, SFX_LABELS, effectName } from './labels';
import { AUTO_CAPTIONS } from './Loadout';
import { Fader, Section, Segmented, Toggle } from './ui';

export type EffectKind = 'zoom_punch' | 'freeze_frame' | 'shake' | 'flash' | 'callout';

/** What every panel gets. None of it changes while the preview plays. */
type PanelBase = {
  state: QuickEditorState;
  /** One undo step. */
  commit: (updater: StateUpdater) => void;
  /** A run of changes to the same control (a fader drag) becomes one undo step. */
  tweak: (key: string, updater: StateUpdater) => void;
  playhead: PlayheadStore;
};

/* ---------- Layout ---------- */

/** Named as the Simple view's cards are, by layoutName. */
const LAYOUTS: LayoutMode[] = ['stacked_cam_top', 'stacked_game_top', 'pip_corner', 'blur_fit', 'fill_crop'];

/** A 9:16 sketch of where cam, game and HUD land. */
function LayoutSketch({ mode, hud }: { mode: LayoutMode; hud: boolean }) {
  const W = 27;
  const H = 48;
  const stacked = isStackedLayout(mode);
  const camH = 17;
  const hudH = stacked && hud ? 7 : 0;
  let cam: { y: number; h: number } | null = null;
  let game = { x: 0, y: 0, w: W, h: H };
  let hudBand: { y: number; h: number } | null = null;
  if (mode === 'stacked_cam_top') {
    cam = { y: 0, h: camH };
    hudBand = hudH ? { y: camH, h: hudH } : null;
    game = { x: 0, y: camH + hudH, w: W, h: H - camH - hudH };
  } else if (mode === 'stacked_game_top') {
    game = { x: 0, y: 0, w: W, h: H - camH - hudH };
    hudBand = hudH ? { y: game.h, h: hudH } : null;
    cam = { y: H - camH, h: camH };
  } else if (mode === 'blur_fit') {
    game = { x: 0, y: 16, w: W, h: 16 };
  }
  return (
    <svg className="qe-layout-card__sketch" viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
      <rect className="qe-sketch__frame" x="0.5" y="0.5" width={W - 1} height={H - 1} />
      <rect className="qe-sketch__game" x={game.x + 1} y={game.y + 1} width={game.w - 2} height={Math.max(0, game.h - 2)} />
      {hudBand ? <rect className="qe-sketch__hud" x="1" y={hudBand.y + 1} width={W - 2} height={hudBand.h - 2} /> : null}
      {cam ? <rect className="qe-sketch__cam" x="1" y={cam.y + 1} width={W - 2} height={cam.h - 2} /> : null}
      {mode === 'pip_corner' ? <rect className="qe-sketch__cam" x="3" y="3" width="10" height="10" /> : null}
    </svg>
  );
}

export const LayoutPanel = memo(function LayoutPanel({
  state,
  commit,
  tweak,
  presets,
  cardSizes,
  onPresetsChange,
  onAddStickerFile,
  onEditCrops,
  onSaveEmote,
  extrasOnly = false,
}: PanelBase & {
  /** Leaves out the layout cards, for a screen that shows its own. */
  extrasOnly?: boolean;
  presets: ChannelLayoutPreset[];
  /** The wall's saved cam size per card, so a layout lands on its card's own. */
  cardSizes: WallState['sizes'];
  onPresetsChange: (presets: ChannelLayoutPreset[]) => void;
  onAddStickerFile: (file: File) => void;
  onEditCrops: () => void;
  onSaveEmote: () => void;
}) {
  const [presetName, setPresetName] = useState('');
  const [presetError, setPresetError] = useState<string | null>(null);
  const stickerInputRef = useRef<HTMLInputElement | null>(null);
  const stacked = isStackedLayout(state.layoutMode);
  const hasCam = stacked || state.layoutMode === 'pip_corner';

  const showStored = (next: ChannelLayoutPreset[] | null) => {
    setPresetError(next ? null : 'This browser could not save presets. Allow this site to store data, then try again.');
    if (next) onPresetsChange(next);
    return next !== null;
  };

  const savePreset = () => {
    const trimmed = presetName.trim();
    if (!trimmed) return;
    // Saving under the same name replaces that preset; any other name gets its own.
    // Against the stored list, not this tab's copy, so a name another tab saved is replaced, not doubled.
    const saved = showStored(channelPresetsStorage.upsert(channelPresetFrom(state, trimmed, channelPresetsStorage.load())));
    if (saved) setPresetName('');
  };

  return (
    <>
      {extrasOnly ? null : <Section title="Layout">
        <div className="qe-layout-cards">
          {LAYOUTS.map((mode) => (
            <button
              key={mode}
              type="button"
              className="qe-layout-card"
              aria-pressed={state.layoutMode === mode}
              onClick={() => commit((prev) => withCardSize({ ...prev, layoutMode: mode }, cardSizes))}
            >
              <LayoutSketch mode={mode} hud={Boolean(state.hudRect)} />
              <span className="qe-layout-card__label">{layoutName(mode)}</span>
            </button>
          ))}
        </div>

        {stacked ? (
          <Fader
            label="Cam share of the frame"
            value={Math.round(state.camSplitRatio * 100)}
            min={20}
            max={60}
            onChange={(v) => tweak('camSplit', (prev) => ({ ...prev, camSplitRatio: v / 100 }))}
          />
        ) : null}
        {state.layoutMode === 'pip_corner' ? (
          <Fader
            label="Cam width"
            value={Math.round(state.pipScale * 100)}
            min={18}
            max={50}
            onChange={(v) => tweak('pipScale', (prev) => ({ ...prev, pipScale: v / 100 }))}
          />
        ) : null}

        {stacked ? (
          <div className="qe-hud-row">
            <Toggle
              label="HUD strip"
              hint="A third crop, such as the kill feed or minimap, between cam and game."
              checked={Boolean(state.hudRect)}
              onChange={(on) => commit((prev) => ({ ...prev, hudRect: on ? { ...DEFAULT_HUD_RECT } : null }))}
            />
            {state.hudRect ? (
              <button type="button" className="qe-btn" onClick={onEditCrops}>
                Place the HUD box
              </button>
            ) : null}
          </div>
        ) : null}
      </Section>}

      <Section title="Crop presets">
        <div className="qe-row">
          <input
            type="text"
            className="qe-input"
            aria-label="Preset name"
            placeholder="Preset name, such as Main cam"
            value={presetName}
            onChange={(e) => setPresetName(e.target.value)}
            onKeyDown={(e) => {
              // Enter that confirms IME text is not a save.
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) savePreset();
            }}
          />
          <button type="button" className="qe-btn" disabled={!presetName.trim()} onClick={savePreset}
            title={presetName.trim() ? undefined : 'Type a preset name first'}>
            Save
          </button>
        </div>
        {presetError ? (
          <p className="qe-error" role="alert">
            {presetError}
          </p>
        ) : null}
        {presets.length > 0 ? (
          <ul className="qe-list">
            {presets.map((preset) => (
              <li key={preset.id} className="qe-list__row">
                <span className="qe-list__name">{preset.name}</span>
                <button
                  type="button"
                  className="qe-btn qe-btn--quiet"
                  onClick={() => commit((prev) => applyChannelPreset(prev, preset))}
                >
                  Apply
                </button>
                <button
                  type="button"
                  className="qe-btn qe-btn--quiet"
                  aria-label={`Remove preset ${preset.name}`}
                  onClick={() => showStored(channelPresetsStorage.remove(preset.id))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="qe-note">Place the crop boxes once, then save them for this channel. Presets stay in this browser.</p>
        )}
      </Section>

      {hasCam ? (
        <Section title="Emote from the cam">
          <p className="qe-note">
            Saves the cam box at the playhead as a 112 × 112 PNG, a common emote size.
          </p>
          <button type="button" className="qe-btn" onClick={onSaveEmote}>
            <WorkspaceIcon name="download" size={16} />
            Save emote PNG
          </button>
        </Section>
      ) : null}

      <Section title="Stickers">
        <input
          ref={stickerInputRef}
          type="file"
          accept="image/png,image/webp,image/jpeg"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onAddStickerFile(f);
            e.target.value = '';
          }}
        />
        <button type="button" className="qe-btn" onClick={() => stickerInputRef.current?.click()}>
          <WorkspaceIcon name="plus" size={16} />
          Add an image
        </button>
        {state.stickers.length > 0 ? (
          <ul className="qe-list">
            {state.stickers.map((stk) => (
              <li key={stk.id} className="qe-list__card">
                <div className="qe-list__row">
                  <span className="qe-list__name">{stk.name}</span>
                  <button
                    type="button"
                    className="qe-btn qe-btn--quiet"
                    aria-label={`Remove sticker ${stk.name}`}
                    onClick={() =>
                      commit((prev) => ({ ...prev, stickers: prev.stickers.filter((s) => s.id !== stk.id) }))
                    }
                  >
                    Remove
                  </button>
                </div>
                <Fader
                  label="Size"
                  value={Math.round(stk.scale * 100)}
                  min={10}
                  max={60}
                  onChange={(v) =>
                    tweak(`sticker:${stk.id}`, (prev) => ({
                      ...prev,
                      stickers: prev.stickers.map((s) => (s.id === stk.id ? { ...s, scale: v / 100 } : s)),
                    }))
                  }
                />
              </li>
            ))}
          </ul>
        ) : null}
      </Section>
    </>
  );
});

/* ---------- Captions ---------- */

const CAPTION_STYLES = CAPTION_ROWS.map(([id, label]) => ({ id, label }));

/**
 * A two-word specimen in a dark frame, drawn the way the export draws it: the
 * second word is the one being spoken, in the clip's own caption colour.
 */
function CaptionSpecimen({ style }: { style: CaptionStyle }) {
  const caps = style === 'pop' || style === 'highlight';
  const words = caps ? ['NICE', 'SHOT'] : ['nice', 'shot'];
  return (
    <svg className="qe-specimen" viewBox="0 0 120 40" aria-hidden="true" data-style={style}>
      <rect className="qe-specimen__frame" width="120" height="40" />
      {style === 'bar' ? <rect className="qe-specimen__bar" x="18" y="9" width="84" height="22" /> : null}
      {style === 'karaoke_box' ? <rect className="qe-specimen__box" x="61" y="9" width="40" height="22" /> : null}
      <text className="qe-specimen__word" x="40" y="25" textAnchor="middle">
        {words[0]}
      </text>
      <text className="qe-specimen__word qe-specimen__word--active" x="81" y="25" textAnchor="middle">
        {words[1]}
      </text>
    </svg>
  );
}

type WordRef = { lineId: string; index: number; start: number; end: number; text: string };

/**
 * Every timed word as one row of buttons. Pick words and cut them: the video
 * under them goes too. The spoken word lights as the preview plays, set in
 * place from the playhead so the panel never re-renders for it.
 */
export function TranscriptCutter({
  lines,
  playhead,
  onSeek,
  onCut,
}: {
  lines: CaptionLine[];
  playhead: PlayheadStore;
  onSeek: (t: number) => void;
  onCut: (ranges: Array<{ start: number; end: number }>) => void;
}) {
  const words = useMemo<WordRef[]>(
    () =>
      lines.flatMap((line) =>
        (line.words ?? []).map((w, index) => ({ lineId: line.id, index, start: w.start, end: w.end, text: w.text })),
      ),
    [lines],
  );
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const listRef = useRef<HTMLDivElement | null>(null);
  // The word's time is part of its key, so an edit that moves the line's words drops the pick.
  const keyOf = (w: WordRef) => `${w.lineId}:${w.index}:${w.start}:${w.end}`;

  // Drop picks that no longer exist after an edit.
  useEffect(() => {
    setPicked((prev) => {
      const live = new Set(words.map(keyOf));
      const next = new Set([...prev].filter((k) => live.has(k)));
      return next.size === prev.size ? prev : next;
    });
  }, [words]);

  useEffect(() => {
    let lit: HTMLElement | null = null;
    const light = (t: number) => {
      const i = words.findIndex((w) => t >= w.start && t < w.end);
      const el = i >= 0 ? (listRef.current?.children[i] as HTMLElement | undefined) ?? null : null;
      if (el === lit) return;
      lit?.removeAttribute('data-current');
      el?.setAttribute('data-current', 'true');
      lit = el;
    };
    light(playhead.get());
    const stop = playhead.subscribe(light);
    return () => {
      stop();
      lit?.removeAttribute('data-current');
    };
  }, [playhead, words]);

  if (words.length === 0) {
    return (
      <p className="qe-note">
        Cutting by words needs the time of each word.{' '}
        {AUTO_CAPTIONS ? 'Captions made on this device and imported files have it' : 'An imported .srt or .vtt file has it'};
        typed lines do not.
      </p>
    );
  }

  const cut = () => {
    // Neighbouring picked words become one range, so the gap between them goes too.
    // A moved caption line can sit out of time order, so walk the words by time.
    const ranges: Array<{ start: number; end: number }> = [];
    let run: { start: number; end: number } | null = null;
    // Overlapping lines can overlap two runs; they become one, so no cut lands on footage the other moved.
    const push = (r: { start: number; end: number }) => {
      const last = ranges[ranges.length - 1];
      if (last && r.start < last.end) last.end = Math.max(last.end, r.end);
      else ranges.push(r);
    };
    [...words].sort((a, b) => a.start - b.start).forEach((w) => {
      if (picked.has(keyOf(w))) {
        run = run ? { start: run.start, end: Math.max(run.end, w.end) } : { start: w.start, end: w.end };
      } else if (run) {
        push(run);
        run = null;
      }
    });
    if (run) push(run);
    setPicked(new Set());
    onCut(ranges);
  };

  return (
    <>
      <div className="qe-words" ref={listRef} role="group" aria-label="Transcript words">
        {words.map((w) => {
          const key = keyOf(w);
          const on = picked.has(key);
          return (
            <button
              key={key}
              type="button"
              className="qe-word"
              aria-pressed={on}
              onClick={(e) => {
                if (e.altKey) {
                  onSeek(w.start);
                  return;
                }
                setPicked((prev) => {
                  const next = new Set(prev);
                  if (on) next.delete(key);
                  else next.add(key);
                  return next;
                });
              }}
            >
              {w.text}
            </button>
          );
        })}
      </div>
      <div className="qe-row">
        <button type="button" className="qe-btn" disabled={picked.size === 0} onClick={cut}>
          {picked.size === 0 ? 'Pick words to cut' : `Cut ${picked.size} ${picked.size === 1 ? 'word' : 'words'}`}
        </button>
        <span className="qe-note qe-note--inline">Alt-click a word to jump to it.</span>
      </div>
    </>
  );
}

export const CaptionsPanel = memo(function CaptionsPanel({
  state,
  commit,
  tweak,
  playhead,
  captionStatus,
  hasSound = true,
  onAutoCaptions,
  onImportSubtitles,
  onSeek,
}: PanelBase & {
  captionStatus: AutoCaptionStatus;
  /** Nothing can be made from what’s said in a clip with no sound. */
  hasSound?: boolean;
  onAutoCaptions: () => void;
  onImportSubtitles: (file: File) => void;
  onSeek: (t: number) => void;
}) {
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);
  const { busy, text: news } = captioning(captionStatus);
  const canHear = AUTO_CAPTIONS && (hasSound || busy);
  const setCaptions = (patch: Partial<QuickEditorState['captions']>) =>
    commit((prev) => ({ ...prev, captions: { ...prev.captions, ...patch } }));
  const updateLine = (id: string, patch: Partial<CaptionLine>, key?: string) => {
    const updater: StateUpdater = (prev) => ({
      ...prev,
      captions: {
        ...prev.captions,
        lines: prev.captions.lines.map((l) => (l.id === id ? { ...l, ...patch } : l)),
      },
    });
    if (key) tweak(key, updater);
    else commit(updater);
  };
  // Typing retimes from the line as it was when the field took focus, so a word deleted and retyped gets its time back.
  const textEditBase = useRef(new Map<string, CaptionLine>());
  // While From sits past To a line has no span to stretch words over, so its last good timing waits here.
  const lastGoodTiming = useRef(new Map<string, CaptionLine>());
  // Word timings stretch with the line, so cutting by words and the karaoke highlight follow it.
  const retimeLine = (line: CaptionLine, start: number, end: number, key: string) => {
    if (line.end > line.start) lastGoodTiming.current.set(line.id, line);
    const saved = lastGoodTiming.current.get(line.id);
    const from = saved?.text === line.text ? saved : line;
    const span = from.end - from.start;
    const scale = (end - start) / span;
    const words =
      from.words && span > 0 && end > start
        ? from.words.map((w) => ({ ...w, start: start + (w.start - from.start) * scale, end: start + (w.end - from.start) * scale }))
        : undefined;
    updateLine(line.id, { start, end, words }, key);
  };
  // A new line is empty and ready to type in straight away.
  const added = useRef<string | null>(null);
  const linesRef = useRef<HTMLUListElement | null>(null);
  useEffect(() => {
    if (!added.current) return;
    const input = linesRef.current?.querySelector<HTMLInputElement>(`[data-line="${added.current}"]`);
    if (!input) return;
    added.current = null;
    input.focus();
  }, [state.captions.lines]);
  const addLine = () => {
    const id = nextEditorId('cap');
    added.current = id;
    commit((prev) => {
      const start = Number(playhead.get().toFixed(2));
      const end = Number((start + 1.8).toFixed(2));
      return { ...prev, captions: { ...prev.captions, enabled: true, lines: [...prev.captions.lines, { id, start, end, text: '' }] } };
    });
  };
  const specimenColour = { '--qe-caption-highlight': highlightOf(state.captions.highlightColor) } as CSSProperties;

  return (
    <>
      <Section title="Captions">
        <Toggle
          label="Show captions in the preview and the MP4"
          checked={state.captions.enabled}
          onChange={(enabled) => setCaptions({ enabled })}
        />
        <div className="qe-row qe-row--wrap">
          {canHear && (
            <button type="button" className="qe-btn" onClick={onAutoCaptions}>
              {busy ? 'Stop making captions' : 'Make captions from what’s said'}
            </button>
          )}
          <button type="button" className="qe-btn qe-btn--quiet" onClick={() => subtitleInputRef.current?.click()}>
            Import .srt or .vtt
          </button>
          <button type="button" className="qe-btn qe-btn--quiet" onClick={addLine}>
            <WorkspaceIcon name="plus" size={16} />
            Add caption line
          </button>
        </div>
        <input
          ref={subtitleInputRef}
          type="file"
          accept=".srt,.vtt,text/plain"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onImportSubtitles(f);
            e.target.value = '';
          }}
        />
        <p className="qe-note" role="status">
          {captionStatus.state === 'idle' && canHear
            ? `English only. The first time, it downloads a ${SPEECH_MODEL.megabytes} MB speech model. Your video never leaves this device.`
            : null}
          {captionStatus.state === 'error' ? null : news}
          {captionStatus.state === 'done' && captionStatus.lineCount
            ? `Made ${captionStatus.lineCount} caption ${captionStatus.lineCount === 1 ? 'line' : 'lines'}.`
            : null}
        </p>
        {captionStatus.state === 'error' ? <p className="qe-error">{captionStatus.message}</p> : null}
      </Section>

      <Section title="Style">
        <div className="qe-specimens" style={specimenColour}>
          {CAPTION_STYLES.map(({ id, label }) => (
            <button
              key={id}
              type="button"
              className="qe-specimen-card"
              aria-pressed={state.captions.style === id}
              onClick={() => setCaptions({ style: id })}
            >
              <CaptionSpecimen style={id} />
              <span className="qe-specimen-card__label">{label}</span>
            </button>
          ))}
        </div>
        <Toggle
          label="Mask swear words"
          checked={state.captions.profanityMask}
          onChange={(profanityMask) => setCaptions({ profanityMask })}
        />
        <Toggle
          label="Beep over masked words"
          hint={`Needs the time of each word, which ${AUTO_CAPTIONS ? 'captions made on this device and imported files' : 'imported files'} have.`}
          checked={state.captions.bleep}
          disabled={!state.captions.profanityMask}
          onChange={(bleep) => setCaptions({ bleep })}
        />
        <Fader
          label="Height on screen"
          value={Math.round(state.captions.yRatio * 100)}
          min={18}
          max={70}
          onChange={(v) => tweak('captionY', (prev) => ({ ...prev, captions: { ...prev.captions, yRatio: v / 100 } }))}
        />
      </Section>

      <Section title="Cut by words">
        <TranscriptCutter
          lines={state.captions.lines}
          playhead={playhead}
          onSeek={onSeek}
          onCut={(ranges) => commit((prev) => cutOutputRanges(prev, ranges))}
        />
      </Section>

      <Section title="Lines">
        {state.captions.lines.length === 0 ? (
          <p className="qe-note">No lines yet. Add one at the playhead{AUTO_CAPTIONS ? ', make them on this device,' : ''} or import a file.</p>
        ) : (
          <ul className="qe-list" ref={linesRef}>
            {state.captions.lines.map((line, i) => (
              <li key={line.id} className="qe-list__card">
                <input
                  type="text"
                  className="qe-input"
                  aria-label="Caption line text"
                  placeholder="Type the caption"
                  data-line={line.id}
                  value={line.text}
                  onFocus={() => textEditBase.current.set(line.id, line)}
                  onBlur={() => textEditBase.current.delete(line.id)}
                  onChange={(e) => {
                    const base = textEditBase.current.get(line.id);
                    const from = base && base.start === line.start && base.end === line.end ? base : line;
                    const { text, words } = retimeEditedLine(from, e.target.value);
                    updateLine(line.id, { text, words }, `text:${line.id}`);
                  }}
                />
                <div className="qe-row qe-row--wrap">
                  <label className="qe-inline-field">
                    <span>From</span>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      className="qe-input qe-input--time"
                      aria-label="Caption start seconds"
                      value={line.start}
                      onChange={(e) =>
                        retimeLine(line, Number.parseFloat(e.target.value) || 0, line.end, `start:${line.id}`)
                      }
                    />
                  </label>
                  <label className="qe-inline-field">
                    <span>To</span>
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      className="qe-input qe-input--time"
                      aria-label="Caption end seconds"
                      value={line.end}
                      onChange={(e) =>
                        retimeLine(line, line.start, Number.parseFloat(e.target.value) || 0.2, `end:${line.id}`)
                      }
                    />
                  </label>
                  <div className="qe-swatches" role="group" aria-label={`Speaker for line ${i + 1}`}>
                    {SPEAKER_COLORS.map((colour, speaker) => (
                      <button
                        key={colour}
                        type="button"
                        className="qe-swatch"
                        style={{ '--qe-swatch': colour } as CSSProperties}
                        aria-pressed={(line.speaker ?? 0) === speaker}
                        aria-label={`Speaker ${speaker + 1}`}
                        onClick={() => updateLine(line.id, { speaker })}
                      />
                    ))}
                  </div>
                  <button
                    type="button"
                    className="qe-btn qe-btn--quiet"
                    aria-label={`Remove caption line ${i + 1}`}
                    onClick={() =>
                      commit((prev) => ({
                        ...prev,
                        captions: { ...prev.captions, lines: prev.captions.lines.filter((l) => l.id !== line.id) },
                      }))
                    }
                  >
                    Remove
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </>
  );
});

/* ---------- Effects ---------- */

const EFFECTS: Array<{ kind: Exclude<EffectKind, 'callout'>; title?: string }> = [
  { kind: 'zoom_punch' },
  { kind: 'freeze_frame' },
  { kind: 'shake' },
  { kind: 'flash', title: 'Capped so it stays safe for photosensitive viewers' },
];

const COLOR_LOOKS = LOOK_ROWS.map(([id, label]) => ({ id, label }));

const TARGETS: ReadonlyArray<{ value: EffectTarget; label: string }> = [
  { value: 'cam', label: 'Cam' },
  { value: 'game', label: 'Game' },
  { value: 'both', label: 'Both' },
];

const PICTURE: Array<{ key: keyof PictureAdjust; label: string; min: number }> = [
  { key: 'exposure', label: 'Exposure', min: -100 },
  { key: 'contrast', label: 'Contrast', min: -100 },
  { key: 'saturation', label: 'Saturation', min: -100 },
  { key: 'vignette', label: 'Vignette', min: 0 },
  { key: 'grain', label: 'Grain', min: 0 },
];

const signed = (v: number) => (v > 0 ? `+${v}` : String(v));

export const EffectsPanel = memo(function EffectsPanel({
  state,
  commit,
  tweak,
  effectTarget,
  onEffectTarget,
  calloutLabel,
  onCalloutLabel,
  onApplyVibe,
  onAddEffect,
  trimStart,
  trimEnd,
  onTrimStart,
  onTrimEnd,
  onApplyTrim,
}: PanelBase & {
  effectTarget: EffectTarget;
  onEffectTarget: (target: EffectTarget) => void;
  calloutLabel: string;
  onCalloutLabel: (label: string) => void;
  onApplyVibe: (bundle: VibeBundleId) => void;
  onAddEffect: (kind: EffectKind) => void;
  trimStart: string;
  trimEnd: string;
  onTrimStart: (value: string) => void;
  onTrimEnd: (value: string) => void;
  onApplyTrim: () => void;
}) {
  const hasHook = state.segments.some(isHookSegment);
  const adjusted = PICTURE.some(({ key }) => state.adjust[key] !== 0);

  return (
    <>
      <Section title="Bundles at the playhead">
        <div className="qe-row qe-row--wrap">
          <button type="button" className="qe-btn" onClick={() => onApplyVibe('hype')}>
            Hype
          </button>
          <button type="button" className="qe-btn" onClick={() => onApplyVibe('clutch_freeze')}>
            Clutch freeze
          </button>
          <button type="button" className="qe-btn" onClick={() => onApplyVibe('velocity')}>
            Velocity
          </button>
        </div>
      </Section>

      <Section title="One effect at the playhead">
        <Segmented label="Effect target" options={TARGETS} value={effectTarget} onChange={onEffectTarget} size="sm" />
        <div className="qe-grid-2">
          {EFFECTS.map(({ kind, title }) => (
            <button key={kind} type="button" className="qe-btn" title={title} onClick={() => onAddEffect(kind)}>
              {EFFECT_LABELS[kind]}
            </button>
          ))}
        </div>
        <div className="qe-row">
          <input
            type="text"
            className="qe-input"
            aria-label="Callout text"
            value={calloutLabel}
            onChange={(e) => onCalloutLabel(e.target.value)}
          />
          <button type="button" className="qe-btn" onClick={() => onAddEffect('callout')}>
            Add callout
          </button>
        </div>
      </Section>

      <Section title="Headline">
        <input
          type="text"
          className="qe-input"
          aria-label="Headline"
          placeholder="Such as: He did NOT see that coming"
          maxLength={60}
          value={state.hookHeadline}
          onChange={(e) => tweak('hookHeadline', (prev) => ({ ...prev, hookHeadline: e.target.value }))}
        />
        <p className="qe-note">
          {hasHook
            ? 'Shows over the hook, the first second of the clip.'
            : 'Stays up for the whole clip. If you add a hook, it shows over the hook only.'}
        </p>
      </Section>

      <Section
        title="Picture"
        action={
          adjusted ? (
            <button
              type="button"
              className="qe-btn qe-btn--quiet"
              onClick={() => commit((prev) => ({ ...prev, adjust: { ...NEUTRAL_ADJUST } }))}
            >
              Reset
            </button>
          ) : undefined
        }
      >
        <label className="qe-field">
          <span className="qe-field__label">Colour look</span>
          <select
            className="qe-select"
            aria-label="Colour look"
            value={state.colorLook}
            onChange={(e) => commit((prev) => ({ ...prev, colorLook: e.target.value as ColorLook }))}
          >
            {COLOR_LOOKS.map(({ id, label }) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        {PICTURE.map(({ key, label, min }) => (
          <Fader
            key={key}
            label={label}
            value={Math.round(state.adjust[key] * 100)}
            min={min}
            max={100}
            format={min < 0 ? signed : undefined}
            onChange={(v) => tweak(`adjust:${key}`, (prev) => ({ ...prev, adjust: { ...prev.adjust, [key]: v / 100 } }))}
          />
        ))}
      </Section>

      <Section title="Trim the source">
        <div className="qe-row">
          <label className="qe-inline-field">
            <span>From</span>
            <input
              type="number"
              step="0.1"
              min="0"
              className="qe-input qe-input--time"
              aria-label="Trim start seconds"
              value={trimStart}
              onChange={(e) => onTrimStart(e.target.value)}
            />
          </label>
          <label className="qe-inline-field">
            <span>To</span>
            <input
              type="number"
              step="0.1"
              min="0.2"
              className="qe-input qe-input--time"
              aria-label="Trim end seconds"
              value={trimEnd}
              onChange={(e) => onTrimEnd(e.target.value)}
            />
          </label>
          <button type="button" className="qe-btn" onClick={onApplyTrim}>
            Trim
          </button>
        </div>
      </Section>

      {state.effects.length > 0 ? (
        <Section title="On the timeline">
          <ul className="qe-list">
            {state.effects.map((eff) => (
              <li key={eff.id} className="qe-list__row">
                <span className="qe-list__name">
                  {effectName(eff)}{eff.type === 'fx' ? '' : ` · ${eff.target}`}
                  <span className="qe-list__time">{eff.start.toFixed(1)}s</span>
                </span>
                <button
                  type="button"
                  className="qe-btn qe-btn--quiet"
                  aria-label={`Remove ${effectName(eff)} at ${eff.start.toFixed(1)} seconds`}
                  onClick={() => commit((prev) => followFreezes(prev, { ...prev, effects: prev.effects.filter((x) => x.id !== eff.id) }))}
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
});

/* ---------- Audio ---------- */

const VOICE_FX: ReadonlyArray<{ value: VoiceFxId; title: string }> = [
  { value: 'none', title: 'No voice effect' },
  { value: 'comms_radio', title: 'Comms radio' },
  { value: 'megaphone', title: 'Megaphone' },
  { value: 'deep_bass', title: 'Deep bass voice' },
  { value: 'reverb', title: 'Room reverb' },
];

export const AudioPanel = memo(function AudioPanel({
  state,
  commit,
  tweak,
  playhead,
  onAddMusicFile,
  onRemoveMusic,
}: PanelBase & {
  onAddMusicFile: (file: File) => void;
  onRemoveMusic: () => void;
}) {
  const musicInputRef = useRef<HTMLInputElement | null>(null);
  const { audio } = state;
  const setAudio = (patch: Partial<QuickEditorState['audio']>) =>
    commit((prev) => ({ ...prev, audio: { ...prev.audio, ...patch } }));
  const tweakMusic = (key: string, patch: Partial<NonNullable<QuickEditorState['audio']['music']>>) =>
    tweak(`music:${key}`, (prev) =>
      prev.audio.music ? { ...prev, audio: { ...prev.audio, music: { ...prev.audio.music, ...patch } } } : prev,
    );

  return (
    <>
      <Section title="Mix">
        <Fader
          label="Volume"
          value={Math.round(audio.masterVolume * 100)}
          min={0}
          max={150}
          onChange={(v) => tweak('masterVolume', (prev) => ({ ...prev, audio: { ...prev.audio, masterVolume: v / 100 } }))}
        />
        <Toggle
          label="Even loudness"
          hint="Sets the finished mix to −14 LUFS with peaks under −1 dB, a common level for short video."
          checked={audio.normalize}
          onChange={(normalize) => setAudio({ normalize })}
        />
        <Toggle
          label="Voice boost"
          hint="Cuts rumble under 80 Hz, lifts presence and limits peaks."
          checked={audio.voiceBoost}
          onChange={(voiceBoost) => setAudio({ voiceBoost })}
        />
        <Toggle
          label="Lower the voice under sound effects"
          checked={audio.autoDuckSfx}
          onChange={(autoDuckSfx) => setAudio({ autoDuckSfx })}
        />
      </Section>

      <Section title="Voice effect">
        {/* A list, not buttons: five names do not fit side by side in the inspector. */}
        <select
          className="qe-select qe-select--full"
          aria-label="Voice effect"
          value={audio.voiceFx}
          onChange={(e) => setAudio({ voiceFx: e.target.value as VoiceFxId })}
        >
          {VOICE_FX.map((fx) => (
            <option key={fx.value} value={fx.value}>
              {fx.title}
            </option>
          ))}
        </select>
      </Section>

      <Section title="Music">
        <input
          ref={musicInputRef}
          type="file"
          accept="audio/*"
          hidden
          onChange={(e) => {
            const f = e.target.files?.[0];
            if (f) onAddMusicFile(f);
            e.target.value = '';
          }}
        />
        {audio.music ? (
          <>
            <div className="qe-list__row">
              <span className="qe-list__name">{audio.music.name}</span>
              <button type="button" className="qe-btn qe-btn--quiet" onClick={() => musicInputRef.current?.click()}>
                Replace
              </button>
              <button type="button" className="qe-btn qe-btn--quiet" onClick={onRemoveMusic}>
                Remove
              </button>
            </div>
            <Fader
              label="Music volume"
              value={Math.round(audio.music.volume * 100)}
              min={0}
              max={100}
              onChange={(v) => tweakMusic('volume', { volume: v / 100 })}
            />
            <Fader
              label="Fade in"
              value={audio.music.fadeIn}
              min={0}
              max={3}
              step={0.1}
              format={(v) => `${v.toFixed(1)} s`}
              onChange={(v) => tweakMusic('fadeIn', { fadeIn: v })}
            />
            <Fader
              label="Fade out"
              value={audio.music.fadeOut}
              min={0}
              max={3}
              step={0.1}
              format={(v) => `${v.toFixed(1)} s`}
              onChange={(v) => tweakMusic('fadeOut', { fadeOut: v })}
            />
            <Toggle
              label="Loop to the end of the clip"
              checked={audio.music.loop}
              onChange={(loop) => commit((prev) => (prev.audio.music ? { ...prev, audio: { ...prev.audio, music: { ...prev.audio.music, loop } } } : prev))}
            />
            <Toggle
              label="Lower the music while someone talks"
              checked={audio.music.duckUnderVoice}
              onChange={(duckUnderVoice) =>
                commit((prev) =>
                  prev.audio.music ? { ...prev, audio: { ...prev.audio, music: { ...prev.audio.music, duckUnderVoice } } } : prev,
                )
              }
            />
          </>
        ) : (
          <>
            <button type="button" className="qe-btn" onClick={() => musicInputRef.current?.click()}>
              <WorkspaceIcon name="plus" size={16} />
              Add music
            </button>
            <p className="qe-note">Use music you have the rights to. It stays on this device.</p>
          </>
        )}
      </Section>

      <Section title="Sound effects">
        <p className="qe-note">Made in this browser, free to use.</p>
        <ul className="qe-list">
          {(Object.keys(SFX_LABELS) as Array<keyof typeof SFX_LABELS>).map((kind) => (
            <li key={kind} className="qe-list__row">
              <span className="qe-list__name">{SFX_LABELS[kind]}</span>
              <button
                type="button"
                className="qe-btn qe-btn--quiet"
                aria-label={`Listen to ${SFX_LABELS[kind]}`}
                onClick={() => playPreviewSfx(kind)}
              >
                Listen
              </button>
              <button
                type="button"
                className="qe-btn qe-btn--quiet"
                aria-label={`Add ${SFX_LABELS[kind]} at the playhead`}
                onClick={() => {
                  playPreviewSfx(kind);
                  const time = Number(playhead.get().toFixed(2));
                  commit((prev) => ({
                    ...prev,
                    audio: {
                      ...prev.audio,
                      sfxCues: [...prev.audio.sfxCues, { id: nextEditorId('sfx'), kind, time, volume: 0.85 }],
                    },
                  }));
                }}
              >
                Add
              </button>
            </li>
          ))}
        </ul>
      </Section>

      {audio.sfxCues.length > 0 ? (
        <Section title="On the timeline">
          <ul className="qe-list">
            {audio.sfxCues.map((cue) => (
              <li key={cue.id} className="qe-list__row">
                <span className="qe-list__name">
                  {SFX_LABELS[cue.kind]}
                  <span className="qe-list__time">{cue.time.toFixed(2)}s</span>
                </span>
                <button
                  type="button"
                  className="qe-btn qe-btn--quiet"
                  aria-label={`Remove ${SFX_LABELS[cue.kind]} at ${cue.time.toFixed(2)} seconds`}
                  onClick={() =>
                    commit((prev) => ({
                      ...prev,
                      audio: { ...prev.audio, sfxCues: prev.audio.sfxCues.filter((c) => c.id !== cue.id) },
                    }))
                  }
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        </Section>
      ) : null}
    </>
  );
});
