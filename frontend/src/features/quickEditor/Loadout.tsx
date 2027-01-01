import { memo, useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import type { AutoCaptionStatus } from './autoCaptions';
import { SPEECH_MODEL } from './speechModel';
import { HIGHLIGHT_SWATCHES, highlightOf, inkFor } from './colour';
import type { StateUpdater } from './EditorTimeline';
import { cutOutputRange, fixCaptionWord, isHookSegment } from './model';
import type { CaptionStyle, ColorLook, QuickEditorState, VibeBundleId } from './model';
import type { PlayheadStore } from './playhead';
import SavedEditPrompt from './SavedEditPrompt';
import { DeckIcon, Segmented, SwitchRow } from './ui';

const STYLES: ReadonlyArray<{ id: CaptionStyle; label: string }> = [
  { id: 'pop', label: 'Pop' },
  { id: 'highlight', label: 'Highlight' },
  { id: 'clean', label: 'Clean' },
  { id: 'bar', label: 'Bar' },
];

/** Named in HIGHLIGHT_SWATCHES order. */
const SWATCH_NAMES = ['Yellow', 'Green', 'Cyan', 'Red', 'Orange', 'Violet'] as const;

const CARTRIDGES: ReadonlyArray<{ id: VibeBundleId; look: ColorLook; name: string; sub: string; dots: string[] }> = [
  { id: 'hype', look: 'vivid_gamer', name: 'Hype', sub: 'Zoom, boom and a flash', dots: ['violet', 'ink', 'mid'] },
  { id: 'clutch_freeze', look: 'high_contrast', name: 'Clutch', sub: 'Freeze, then punch in', dots: ['mid', 'violet'] },
  { id: 'velocity', look: 'clean_pop', name: 'Velocity', sub: 'A cut and a speed-up', dots: ['ink', 'violet'] },
];

/** The desktop app and the offline kit can't reach the speech model, so they offer typed and imported captions only. */
export const AUTO_CAPTIONS = import.meta.env.VITE_SPEECH !== 'off';

/** One tab's part of the loadout, or every part. */
export type LoadoutPart = 'words' | 'cuts' | 'effects';

type Word = { key: string; lineId: string; index: number; text: string; start: number; end: number };

type TapMode = 'cut' | 'fix';

const TAP_MODES: ReadonlyArray<{ value: TapMode; label: string }> = [
  { value: 'cut', label: 'Cut' },
  { value: 'fix', label: 'Fix' },
];

type FixDraft = { id: number; word: Word; text: string };

const MUSIC_NOT_SAVED = 'Your music wasn’t saved. Add it again.';

type Props = {
  state: QuickEditorState;
  /** Only this tab's part; without it, every part. */
  part?: LoadoutPart;
  commit: (updater: StateUpdater) => void;
  playhead: PlayheadStore;
  effectsOpen: boolean;
  hasSound: boolean;
  deadAir: { gaps: number; seconds: number };
  zapSaved: number | null;
  /** Zap's question before a large cut: seconds it would cut, of the clip's seconds. */
  zapAsk: { cut: number; total: number } | null;
  captionStatus: AutoCaptionStatus;
  onZap: () => void;
  onZapCut: () => void;
  onZapKeep: () => void;
  onCaptions: (on: boolean) => void;
  onImportSubtitles: (file: File) => void;
  onHook: (on: boolean) => void;
  onVibe: (bundle: VibeBundleId) => void;
  onEffects: (open: boolean) => void;
  /** A saved edit of this clip waits for Pick up or Start fresh. */
  restoreOffered: boolean;
  /** The clip has been changed since it loaded, before that was answered. */
  restoreEdited: boolean;
  /** A picked-up edit had music, which isn't saved. */
  musicNotSaved: boolean;
  onPickUp: () => void;
  onStartFresh: () => void;
};

function captionHint(status: AutoCaptionStatus, lineCount: number): string {
  if (status.state === 'loading') {
    return status.progress !== undefined ? `${status.detail} (${status.progress}% downloaded)` : status.detail;
  }
  if (status.state === 'transcribing') return status.progress ? `${status.detail} (${status.progress}% done)` : status.detail;
  if (status.state === 'done' && status.lineCount === 0) return 'No speech found in this clip.';
  // Lines can come from an imported .srt or .vtt too, so don't say who made them.
  if (lineCount > 0) return `${lineCount} caption ${lineCount === 1 ? 'line' : 'lines'}`;
  return `English only. Downloads a ${SPEECH_MODEL.megabytes} MB speech model on first use. Your video stays on this device.`;
}

function Loadout({
  part,
  state,
  commit,
  playhead,
  effectsOpen,
  hasSound,
  deadAir,
  zapSaved,
  zapAsk,
  captionStatus,
  onZap,
  onZapCut,
  onZapKeep,
  onCaptions,
  onImportSubtitles,
  onHook,
  onVibe,
  onEffects,
  restoreOffered,
  restoreEdited,
  musicNotSaved,
  onPickUp,
  onStartFresh,
}: Props) {
  const subtitleInputRef = useRef<HTMLInputElement | null>(null);
  const wordsRef = useRef<HTMLDivElement | null>(null);
  const zapRef = useRef<HTMLButtonElement | null>(null);
  const zapNoteRef = useRef<HTMLSpanElement | null>(null);
  const captioned = state.captions.enabled && state.captions.lines.length > 0;
  // The style chips show the picked colour, as the video draws it.
  const highlight = highlightOf(state.captions.highlightColor);
  const styleChipColour = {
    '--qe-caption-highlight': highlight,
    '--qe-caption-highlight-ink': inkFor(highlight),
  } as CSSProperties;
  const busy = captionStatus.state === 'loading' || captionStatus.state === 'transcribing';
  const hasHook = state.segments.some(isHookSegment);
  const [tapMode, setTapMode] = useState<TapMode>('cut');
  const [fixing, setFixing] = useState<FixDraft | null>(null);
  // Escape leaves the word as it was; Enter and Escape hand focus back to the word.
  const fixCancelled = useRef(false);
  // The open draft as of now; each field has its own id, so a field that's gone can't close the next one.
  const fixingRef = useRef<FixDraft | null>(null);
  const draftSerial = useRef(0);
  const refocusWord = useRef<number | null>(null);

  const words = useMemo<Word[]>(
    () =>
      state.captions.lines.flatMap((line) =>
        (line.words ?? []).map((w, i) => ({
          key: `${line.id}:${i}`,
          lineId: line.id,
          index: i,
          text: w.text,
          start: w.start,
          end: w.end,
        })),
      ),
    [state.captions.lines],
  );

  // Light the word under the playhead without re-rendering the card.
  useEffect(() => {
    let lit: HTMLElement | null = null;
    const light = (t: number) => {
      const i = words.findIndex((w) => t >= w.start && t < w.end);
      const el = i >= 0 ? ((wordsRef.current?.children[i] as HTMLElement | undefined) ?? null) : null;
      if (el === lit) return;
      lit?.removeAttribute('data-now');
      el?.setAttribute('data-now', 'true');
      lit = el;
    };
    light(playhead.get());
    const stop = playhead.subscribe(light);
    return () => {
      stop();
      lit?.removeAttribute('data-now');
    };
  }, [playhead, words]);

  const fixMode = tapMode === 'fix' && words.length > 0;

  useEffect(() => {
    const at = refocusWord.current;
    if (fixing || at === null) return;
    refocusWord.current = null;
    const buttons = wordsRef.current?.children;
    if (buttons && buttons.length > 0) (buttons[Math.min(at, buttons.length - 1)] as HTMLElement).focus();
  }, [fixing, words]);

  const showFix = (draft: FixDraft | null) => {
    fixingRef.current = draft;
    setFixing(draft);
  };

  const saveFix = ({ word, text }: FixDraft) =>
    // One undo step, and only if the word is still the one that was tapped.
    commit((prev) => {
      const line = prev.captions.lines.find((l) => l.id === word.lineId);
      return line?.words?.[word.index]?.text === word.text
        ? fixCaptionWord(prev, word.lineId, word.index, text)
        : prev;
    });

  const finishFix = (id: number) => {
    const draft = fixingRef.current;
    if (!draft || draft.id !== id) return;
    if (!fixCancelled.current) saveFix(draft);
    fixCancelled.current = false;
    showFix(null);
  };

  // Tapping a word saves any open fix and opens that word, wherever the fix moved it.
  const tapToFix = (tapped: Word) => {
    const draft = fixingRef.current;
    let index = tapped.index;
    if (draft) {
      saveFix(draft);
      const parts = draft.text.trim().split(/\s+/).filter(Boolean).length;
      if (tapped.lineId === draft.word.lineId && tapped.index > draft.word.index) index += parts - 1;
    }
    const word = { ...tapped, index, key: `${tapped.lineId}:${index}` };
    showFix({ id: ++draftSerial.current, word, text: word.text });
  };

  const zapNote =
    !hasSound ? (
      'This clip has no sound to read.'
    ) : zapAsk ? (
      <>
        {/* One decimal, as the gap note above writes seconds. */}
        <b>
          This cuts {zapAsk.cut.toFixed(1)} s of {zapAsk.total.toFixed(1)} s.
        </b>{' '}
        Cut it?
      </>
    ) : deadAir.gaps > 0 ? (
      <>
        <b>
          {deadAir.gaps} quiet {deadAir.gaps === 1 ? 'gap' : 'gaps'}
        </b>{' '}
        · <span className="cd-nowrap">saves {deadAir.seconds.toFixed(1)} s</span>
      </>
    ) : zapSaved !== null ? (
      <>
        <b>{zapSaved.toFixed(1)} s saved</b> · <span className="cd-nowrap">Undo brings it back</span>
      </>
    ) : (
      'No quiet gaps left.'
    );

  return (
    <div className="cd-loadout">
      {/* Stays mounted, so the music line is announced when its text arrives. */}
      <p className="cd-sr" role="status">
        {musicNotSaved ? MUSIC_NOT_SAVED : ''}
      </p>
      {restoreOffered ? (
        <SavedEditPrompt
          edited={restoreEdited}
          onPickUp={() => {
            onPickUp();
          }}
          onStartFresh={() => {
            onStartFresh();
          }}
        />
      ) : musicNotSaved ? (
        <div className="cd-card">
          <p className="cd-card__note" aria-hidden="true">
            {MUSIC_NOT_SAVED}
          </p>
        </div>
      ) : null}
      {!part || part === 'cuts' ? (
      <section className="cd-card" aria-labelledby="cd-card-tighten">
        <div className="cd-card__head">
          <h2 id="cd-card-tighten">Tighten</h2>
        </div>
        <div className="cd-zap">
          <button type="button" className="cd-btn" ref={zapRef} disabled={deadAir.gaps === 0} onClick={onZap}>
            <DeckIcon name="zap" />
            {deadAir.gaps === 0 && zapSaved !== null ? 'Gaps cut' : 'Cut quiet gaps'}
          </button>
          {/* Focus lands here after Cut, which leaves Zap disabled: it says what was saved and that Undo brings it back. */}
          <span className="cd-zap__note" role="status" tabIndex={-1} ref={zapNoteRef}>
            {zapNote}
          </span>
          {hasSound && zapAsk ? (
            <div className="cd-card__actions cd-zap__ask">
              <button
                type="button"
                className="cd-btn cd-btn--line cd-btn--small"
                onClick={() => {
                  onZapCut();
                  zapNoteRef.current?.focus();
                }}
              >
                Cut
              </button>
              <button
                type="button"
                className="cd-btn cd-btn--line cd-btn--small"
                onClick={() => {
                  onZapKeep();
                  zapRef.current?.focus();
                }}
              >
                Keep
              </button>
            </div>
          ) : null}
        </div>
        <SwitchRow
          label="1 s hook teaser"
          hint={hasSound ? 'Plays the loudest second first' : 'Needs a clip with sound'}
          checked={hasHook}
          disabled={!hasSound}
          onChange={onHook}
        />
      </section>
      ) : null}

      {!part || part === 'words' ? (
      <section className="cd-card" aria-labelledby="cd-card-caption">
        <div className="cd-card__head">
          <h2 id="cd-card-caption">Caption style</h2>
        </div>
        {AUTO_CAPTIONS && (
          <SwitchRow
            label="Auto-captions"
            hint={captionHint(captionStatus, state.captions.lines.length)}
            checked={busy || captioned}
            onChange={onCaptions}
          />
        )}
        {captionStatus.state === 'error' ? <p className="qe-error">{captionStatus.message}</p> : null}
        {captioned ? (
        <>
        <div className="cd-styles" role="group" aria-label="Caption style" style={styleChipColour}>
          {STYLES.map((s) => (
            <button
              key={s.id}
              type="button"
              className="cd-style"
              data-style={s.id}
              aria-pressed={state.captions.style === s.id}
              onClick={() => commit((prev) => ({ ...prev, captions: { ...prev.captions, style: s.id } }))}
            >
              <span className="cd-style__spec" aria-hidden="true">
                {s.id === 'pop' ? (
                  <>
                    Ya<em>y</em>
                  </>
                ) : (
                  <span>{s.id === 'bar' ? 'YAY' : 'Yay'}</span>
                )}
              </span>
              <small>{s.label}</small>
            </button>
          ))}
        </div>
        </>
        ) : (
          <p className="cd-card__note">Styles show here once the clip has a caption.</p>
        )}
        <div className="cd-swatches" role="group" aria-label="Highlight colour">
          {HIGHLIGHT_SWATCHES.map((colour, i) => {
            const picked = highlight === colour;
            return (
              <button
                key={colour}
                type="button"
                className="cd-swatch"
                aria-label={SWATCH_NAMES[i]}
                aria-pressed={picked}
                // The chip is the creator's content colour, not a theme value.
                style={{ '--cd-swatch': colour, color: inkFor(colour) } as CSSProperties}
                onClick={() => commit((prev) => ({ ...prev, captions: { ...prev.captions, highlightColor: colour } }))}
              >
                {picked ? <DeckIcon name="check" /> : null}
              </button>
            );
          })}
        </div>
        <p className="cd-card__note">
          {captioned && state.captions.style === 'clean'
            ? 'Clean keeps every word white. The colour goes on freezes, callouts and the corner camera’s edge.'
            : 'Colours the word being said, freezes, callouts and the corner camera’s edge.'}
        </p>

        <div className="cd-group">
          {words.length > 0 ? (
          <>
          <div className="cd-group__head">
            <h3>{fixMode ? 'Tap a word to fix it' : 'Tap a word to cut it'}</h3>
            <Segmented label="Tap to" options={TAP_MODES} value={tapMode} onChange={setTapMode} size="sm" />
          </div>
            <div
              className="cd-words"
              ref={wordsRef}
              role="group"
              aria-label={fixMode ? 'Words to fix' : 'Words to cut'}
              data-tap={tapMode}
            >
              {words.map((w, i) =>
                fixing?.word.key === w.key ? (
                  <input
                    key={`fix-${fixing.id}`}
                    type="text"
                    className="qe-input cd-word__fix"
                    aria-label={`Fix “${w.text}”`}
                    value={fixing.text}
                    autoFocus
                    onFocus={(e) => e.currentTarget.select()}
                    onChange={(e) => showFix({ ...fixing, text: e.target.value })}
                    onBlur={() => finishFix(fixing.id)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== 'Escape') return;
                      // Keys that confirm or cancel IME text stay with the IME.
                      if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                      e.preventDefault();
                      fixCancelled.current = e.key === 'Escape';
                      refocusWord.current = i;
                      e.currentTarget.blur();
                    }}
                  />
                ) : (
                  <button
                    key={w.key}
                    type="button"
                    className="cd-word"
                    aria-label={fixMode ? `Fix “${w.text}”` : `Cut “${w.text}”`}
                    // While a fix is open the field keeps focus, so its blur can't move the words under this tap.
                    onPointerDown={(e) => {
                      if (fixingRef.current) e.preventDefault();
                    }}
                    onClick={() =>
                      fixMode ? tapToFix(w) : commit((prev) => cutOutputRange(prev, w.start, w.end))
                    }
                  >
                    {w.text}
                  </button>
                ),
              )}
            </div>
          </>
          ) : AUTO_CAPTIONS ? (
            <p className="cd-card__note">
              {captioned
                ? 'These captions have no word timings, so there are no words to cut by. Auto-captions have them.'
                : 'Turn on auto-captions to cut by words.'}
            </p>
          ) : null}
          <button type="button" className="cd-linkish" onClick={() => subtitleInputRef.current?.click()}>
            Import captions (.srt or .vtt)
          </button>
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
        </div>
      </section>
      ) : null}

      {!part || part === 'effects' ? (
      <>
      <section className="cd-card" aria-labelledby="cd-card-finish">
        <div className="cd-card__head">
          <h2 id="cd-card-finish">Quick styles</h2>
          {/* The Effects tab always shows the pads, so only the one long list needs to fold them. */}
          {part ? null : (
            <button
              type="button"
              className="cd-btn cd-btn--line cd-btn--small"
              aria-expanded={effectsOpen}
              onClick={() => onEffects(!effectsOpen)}
            >
              {effectsOpen ? 'Hide effects' : 'Add effects'}
            </button>
          )}
        </div>
        <p className="cd-card__note" id="cd-carts-note">
          Adds these effects at the playhead and a colour look. Undo takes them back.
        </p>
        <div className="cd-carts" role="group" aria-label="Quick styles" aria-describedby="cd-carts-note">
          {CARTRIDGES.map((c) => (
            <button
              key={c.id}
              type="button"
              className="cd-cart"
              onClick={() => onVibe(c.id)}
            >
              <b>{c.name}</b>
              <span className="cd-cart__dots" aria-hidden="true">
                {c.dots.map((d, i) => (
                  <i key={i} data-dot={d} />
                ))}
              </span>
              <small>{c.sub}</small>
            </button>
          ))}
        </div>
      </section>
      <section className="cd-card" aria-labelledby="cd-card-sound">
        <div className="cd-card__head">
          <h2 id="cd-card-sound">Sound</h2>
        </div>
        <SwitchRow
          label="Voice boost"
          hint={hasSound ? 'Clearer, evened-out speech in the exported file' : 'Needs a clip with sound'}
          checked={state.audio.voiceBoost}
          disabled={!hasSound}
          onChange={(on) => commit((prev) => ({ ...prev, audio: { ...prev.audio, voiceBoost: on } }))}
        />
      </section>
      </>
      ) : null}
    </div>
  );
}

export default memo(Loadout);
