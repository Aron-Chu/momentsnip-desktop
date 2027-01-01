import { memo, useEffect, useId, useRef, useState, useSyncExternalStore } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import type { StateUpdater } from './EditorTimeline';
import { boxWords, formatOfState } from './formats';
import type { PlacedBox } from './formats';
import { getOutputDimensions, isStackedLayout, nextEditorId, totalOutputDuration } from './model';
import type { CaptionLine, QuickEditorState } from './model';
import type { PlayheadStore } from './playhead';
import SavedEditPrompt from './SavedEditPrompt';
import type { LoadoutPart } from './Loadout';
import { captionLineAt, gamePan, stageClock, visibleGameRect, withCamSplit, withCaptionText, withGamePan } from './stageFrame';
import { StageIcon } from './StageIcons';

/** The local builds show the edit as four tabs; the hosted page as one list with More tools. */
export const TABBED = ['desktop', 'showcase', 'beta'].includes(import.meta.env.MODE);

/** In the order a clip needs them: frame it, add words, cut gaps, then anything extra. */
const PANELS = ['Frame', 'Words', 'Cut gaps', 'Effects'] as const;
type Panel = (typeof PANELS)[number];
const PART: Partial<Record<Panel, LoadoutPart>> = { Words: 'words', 'Cut gaps': 'cuts', Effects: 'effects' };

const SHAPE_NAMES = { '9:16': 'Vertical video', '1:1': 'Square video', '16:9': 'Wide video' } as const;

type Props = {
  state: QuickEditorState;
  sourceAspect: number;
  isSample: boolean;
  playhead: PlayheadStore;
  commit: (updater: StateUpdater) => void;
  tweak: (key: string, updater: StateUpdater) => void;
  onAspect: (aspect: QuickEditorState['aspect']) => void;
  ready: boolean;
  onDescribe: () => void;
  onRemix: () => void;
  /** A saved edit of this clip waits for an answer. */
  restoreOffered: boolean;
  restoreEdited: boolean;
  onPickUp: () => void;
  onStartFresh: () => void;
  /** A line that needs saying above the framing (a picked-up edit's music, say). */
  notice?: string | null;
  /** Boxes this layout draws from that nobody has placed yet. */
  missing: readonly PlacedBox[];
  /** The boxes are being moved now, in the source panel's place. */
  adjusting: boolean;
  onAdjustBoxes: () => void;
  /** Every layout, as cards. */
  layouts: ReactNode;
  /** One tab's tools, or all of them in one list. */
  tools: (part?: LoadoutPart) => ReactNode;
  /** The effect pads and their number keys go with the Effects tab. */
  onEffects: (open: boolean) => void;
};

/** The caption line at the playhead; re-renders only when that line changes. */
function useLineAt(playhead: PlayheadStore, state: QuickEditorState): CaptionLine | null {
  const id = useSyncExternalStore(playhead.subscribe, () => captionLineAt(state, playhead.get())?.id ?? null);
  return state.captions.lines.find((l) => l.id === id) ?? null;
}

function progress(value: number, min: number, max: number): CSSProperties {
  return { '--st-progress': `${((value - min) / (max - min)) * 100}%` } as CSSProperties;
}

/**
 * The Stage inspector: every layout, the sliders that go with it, the caption,
 * the gaps, the effects, and what the file will be.
 */
function StageInspector({
  state,
  sourceAspect,
  isSample,
  playhead,
  commit,
  tweak,
  onAspect,
  ready,
  onDescribe,
  onRemix,
  restoreOffered,
  restoreEdited,
  onPickUp,
  onStartFresh,
  notice,
  missing,
  adjusting,
  onAdjustBoxes,
  layouts,
  tools,
  onEffects,
}: Props) {
  const ids = useId();
  const asideRef = useRef<HTMLElement | null>(null);
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const moreRef = useRef<HTMLDivElement | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [panel, setPanel] = useState<Panel>('Frame');
  const shown = formatOfState(state);
  const camera = isStackedLayout(state.layoutMode) || state.layoutMode === 'pip_corner';
  const whole = state.layoutMode === 'blur_fit';
  const rect = visibleGameRect(state, sourceAspect);
  const pan = rect ? gamePan(rect).value : 50;
  const split = Math.round(state.camSplitRatio * 100);
  const splitShown = isStackedLayout(state.layoutMode);

  // Answering the saved-edit question takes its buttons away, so focus goes on to the picked layout.
  const refocus = useRef(false);
  useEffect(() => {
    if (restoreOffered || !refocus.current) return;
    refocus.current = false;
    const box = asideRef.current;
    (box?.querySelector<HTMLElement>('.cd-wall__card[aria-pressed="true"]') ??
      box?.querySelector<HTMLElement>('.cd-wall__card'))?.focus();
  }, [restoreOffered]);

  useEffect(() => {
    if (moreOpen) moreRef.current?.scrollIntoView({ block: 'nearest' });
  }, [moreOpen]);

  useEffect(() => {
    if (!TABBED) return;
    onEffects(panel === 'Effects');
    return () => onEffects(false);
  }, [panel, onEffects]);

  // The caption field edits the line at the playhead. While it has focus it keeps
  // the line it started on, so emptying it and typing again puts the words back there.
  const lineAt = useLineAt(playhead, state);
  const editing = useRef<{ id: string; before: CaptionLine } | null>(null);
  const [draft, setDraft] = useState<string | null>(null);
  const captionText = draft ?? lineAt?.text ?? '';

  const { width, height } = getOutputDimensions(state.aspect);

  return (
    <aside className="st-inspector st-card" aria-label="Edit" ref={asideRef}>
      {restoreOffered ? (
        <div className="st-prompt">
          <SavedEditPrompt
            edited={restoreEdited}
            onPickUp={() => {
              setPanel('Frame');
              refocus.current = true;
              onPickUp();
            }}
            onStartFresh={() => {
              setPanel('Frame');
              refocus.current = true;
              onStartFresh();
            }}
          />
        </div>
      ) : null}
      {TABBED && (
        <div className="st-switcher" role="group" aria-label="Edit controls">
          {PANELS.map((item) => (
            <button type="button" key={item} aria-pressed={item === panel}
              onClick={() => {
                setPanel(item);
                if (bodyRef.current) bodyRef.current.scrollTop = 0;
              }}>{item}</button>
          ))}
        </div>
      )}
      <div className="st-inspector__body" ref={bodyRef}>
      <p className="st-notice" role="status">
        {notice ?? ''}
      </p>
      {panel === 'Frame' && <>
      <div className="st-rowhead st-rowhead--aside">
        <h2 id={`${ids}-framing`}>Framing</h2>
        <div className="st-remix-actions">
          <button type="button" className="st-describe st-remix" aria-haspopup="dialog" disabled={!ready} onClick={onRemix}>Remix</button>
          <button className="st-describe" type="button" aria-haspopup="dialog" disabled={!ready} onClick={onDescribe}>Describe edit</button>
        </div>
      </div>
      <div className="st-shapes" role="group" aria-label="Output shape">
        {(['9:16', '1:1', '16:9'] as const).map((ratio) => (
          <button key={ratio} type="button" aria-pressed={state.aspect === ratio} disabled={!ready}
            onClick={() => onAspect(ratio)} title={SHAPE_NAMES[ratio]}>
            <span aria-hidden="true" style={{aspectRatio: ratio.replace(':', '/')}} />{ratio}
          </button>
        ))}
      </div>
      {layouts}
      {shown === null ? (
        <p className="st-note">Camera below with a HUD box is on. It was set in Pro. Pick a layout to change it.</p>
      ) : null}
      {whole ? null : (
        <div className="st-layout-actions" data-ask={missing.length > 0 || undefined}>
          {missing.length > 0 ? (
            <p className="st-note">
              {adjusting
                ? `Drag the ${boxWords(missing)} into place on the source.`
                : `The ${boxWords(missing)} ${missing.length === 2 ? 'are' : 'is'} not placed yet.`}
            </p>
          ) : adjusting ? (
            <p className="st-note">Drag the boxes on the source to change them.</p>
          ) : null}
          {adjusting ? null : (
            <button type="button" disabled={!ready} onClick={onAdjustBoxes}>
              {missing.length > 0 ? `Place the ${missing.length === 2 ? 'boxes' : boxWords(missing)}` : 'Adjust boxes'}
            </button>
          )}
        </div>
      )}
      <div className="st-controls">
        {!whole && rect ? (
          <div className="st-adjust">
            <label htmlFor={`${ids}-pan`}>{camera ? 'Game position' : 'Crop position'}</label>
            <button type="button" className="st-center" aria-label="Center picture" disabled={!ready}
              aria-disabled={pan === 50}
              onClick={() => { if (pan !== 50) commit((prev) => withGamePan(prev, sourceAspect, 50)); }}>
              Center
            </button>
            <output htmlFor={`${ids}-pan`}>{pan}%</output>
            <input
              id={`${ids}-pan`}
              type="range"
              min={0}
              max={100}
              step={1}
              value={pan}
              disabled={!ready}
              aria-valuetext={`${pan}%`}
              style={progress(pan, 0, 100)}
              onChange={(e) => {
                const value = Number(e.target.value);
                tweak('stage-pan', (prev) => withGamePan(prev, sourceAspect, value));
              }}
            />
          </div>
        ) : null}
        {splitShown ? (
          <div className="st-adjust">
            <label htmlFor={`${ids}-split`}>Camera height</label>
            <output htmlFor={`${ids}-split`}>{split}%</output>
            <input
              id={`${ids}-split`}
              type="range"
              min={20}
              max={60}
              step={1}
              value={split}
              disabled={!ready}
              aria-valuetext={`${split}%`}
              style={progress(split, 20, 60)}
              onChange={(e) => {
                const value = Number(e.target.value) / 100;
                tweak('stage-split', (prev) => withCamSplit(prev, sourceAspect, value));
              }}
            />
          </div>
        ) : null}
        {whole ? <p className="st-note st-blurnote">{Math.abs(sourceAspect - width / height) < 0.001 ? 'Your clip already fits this shape. The whole frame stays visible.' : 'Keep the whole frame. A blurred copy fills the empty space.'}</p> : null}

      </div>
      </>}
      <div className="st-controls">
        {(!TABBED || panel === 'Words') && <div className="st-sub">
          <label className="st-toggle">
            <span>{isSample ? 'Sample captions' : 'Captions'}</span>
            <input
              type="checkbox"
              role="switch"
              checked={state.captions.enabled}
              onChange={(e) => {
                const on = e.target.checked;
                commit((prev) => (prev.captions.enabled === on ? prev : { ...prev, captions: { ...prev.captions, enabled: on } }));
              }}
            />
          </label>
          {state.captions.enabled ? (
            <input
              className="st-words"
              type="text"
              maxLength={120}
              aria-label={isSample ? 'Edit the sample caption' : 'Edit the caption at the playhead'}
              placeholder="Type a caption"
              value={captionText}
              onFocus={() => {
                // With no line yet, the words typed become one line over the whole clip, under an id
                // chosen now, so every key edits that one line.
                const id = lineAt?.id ?? nextEditorId('cap');
                const before = lineAt ?? { id, start: 0, end: totalOutputDuration(state), text: '' };
                editing.current = { id, before };
                setDraft(lineAt?.text ?? '');
              }}
              onBlur={() => {
                editing.current = null;
                setDraft(null);
              }}
              onChange={(e) => {
                const text = e.target.value;
                setDraft(text);
                const at = editing.current;
                if (!at) return;
                tweak('stage-caption', (prev) => withCaptionText(prev, at.id, text, at.before));
              }}
            />
          ) : null}
          {TABBED && <p className="st-note">{state.captions.enabled
            ? 'Your first caption covers the whole clip. Move the playhead to edit another line.'
            : 'Turn on captions to put words on the clip.'}</p>}
        </div>}

        {!TABBED && <dl className="st-spec">
          <dt>{SHAPE_NAMES[state.aspect]}</dt>
          <dd>
            {width} × {height}
          </dd>
          <dt>Selection</dt>
          <dd>{stageClock(totalOutputDuration(state))}</dd>
        </dl>}
      </div>

      {TABBED ? PART[panel] && (
        <div className="st-more__body">{tools(PART[panel])}</div>
      ) : <div className="st-more" ref={moreRef}>
        <button
          type="button"
          className="st-more__toggle"
          aria-expanded={moreOpen}
          aria-controls={`${ids}-more`}
          onClick={() => setMoreOpen((open) => !open)}
        >
          <StageIcon name="tools" />
          <span>More tools</span>
          <small>Quiet gaps, caption style, effects, sound</small>
          <StageIcon name="down" />
        </button>
        {moreOpen ? (
          <div id={`${ids}-more`} className="st-more__body">
            {tools()}
          </div>
        ) : null}
      </div>}
      </div>
    </aside>
  );
}

export default memo(StageInspector);
