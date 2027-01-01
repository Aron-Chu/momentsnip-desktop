import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { COMBOS, FX, FX_GROUPS, LOOK_ROWS, TRANSITION_ROWS, fxSpec, matches, type ComboSpec, type FxGroup, type FxSpec, type TransitionGroup, type TransitionKind } from '../features/quickEditor/fx/catalog';
import { NEUTRAL_ADJUST, shownItemStart, updateSegment, type PictureAdjust, type QuickEditorState } from '../features/quickEditor/model';
import { stageClock } from '../features/quickEditor/stageFrame';
import { Fader } from '../features/quickEditor/ui';
import type { Editor } from '../pages/QuickEditor';
import { joinToUse, joinsOf } from './EditorBar';
import { SuIcon } from './icons';
import { Tile, Tiles, useDemoFrames, useTileState, type Demo } from './media';
import { At, Chips, Search, type Change } from './parts';
import { addCombo, addFx } from './ready';

// One picture each, made once, so a tile only redraws when its own clip changes.
const FX_DEMO = new Map<string, Demo>(FX.map((s) => [s.id, {
  kind: 'fx', seconds: Math.min(1.6, s.seconds),
  list: [{ type: 'fx', fx: s.id, label: s.label, intensity: s.amount, start: 0, duration: Math.min(1.6, s.seconds) }],
}]));
const CUT_DEMO = new Map<TransitionKind, Demo>(TRANSITION_ROWS.map((r) => [r[0], { kind: 'cut', id: r[0] }]));
const LOOK_DEMO = new Map<QuickEditorState['colorLook'], Demo>(LOOK_ROWS.map((r) => [r[0], { kind: 'look', id: r[0] }]));

/** A short list to start from: one of each kind that suits most clips. */
const FIRST_PICKS = ['push_in', 'crash_zoom', 'jolt', 'glow', 'spotlight', 'rgb_split', 'color_pop', 'confetti', 'big_title'];
const FX_CHIPS = [{ id: 'First' as const, name: 'Start here' }, { id: 'All' as const, name: `All ${FX.length}` }, ...FX_GROUPS.map((g) => ({ id: g, name: g }))];
const CUT_GROUPS: TransitionGroup[] = ['Basic', 'Slide', 'Wipe', 'Shape', 'Camera', 'Light'];
const CUT_CHIPS = [{ id: 'All' as const, name: 'All' }, ...CUT_GROUPS.map((g) => ({ id: g, name: g }))];
type Tab = 'fx' | 'combos' | 'cuts';

function Nothing({ onClear }: { onClear: () => void }) {
  return <div className="none"><b>Nothing by that name</b><p>Try a feeling, like glitch, warm or shake.</p><button type="button" className="sec" onClick={onClear}>Show everything</button></div>;
}

export function EffectsTool({ ed, change, onAdded }: { ed: Editor; change: Change; onAdded: (id: string | null, from: number, to: number) => void }) {
  const { state } = ed;
  const [tab, setTab] = useState<Tab>('fx');
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<'First' | 'All' | FxGroup>('First');
  const [cutGroup, setCutGroup] = useState<'All' | TransitionGroup>('All');
  const frames = useDemoFrames(ed.videoEl, ed.sourceUrl);
  const tile = useTileState(state);

  const fx = useMemo(() => FX.filter((s) => (query || group === 'All' || (group === 'First' ? FIRST_PICKS.includes(s.id) : s.group === group)) && matches(query, s.name, s.group, s.blurb)), [query, group]);
  const cuts = useMemo(() => TRANSITION_ROWS.filter((r) => (query || cutGroup === 'All' || r[2] === cutGroup) && matches(query, r[1], r[2])), [query, cutGroup]);
  const combos = useMemo(() => COMBOS.filter((c) => matches(query, c.name, c.blurb, ...c.fx.map(([id]) => fxSpec(id)?.name))), [query]);

  const place = (what: FxSpec | ComboSpec) => {
    const now = ed.playhead.get();
    const added = 'fx' in what ? addCombo(state, what, now) : addFx(state, what, now);
    if (added.error) { ed.setErrorBanner(added.error); return; }
    ed.setErrorBanner(null);
    const fresh = added.state.effects.filter((e) => !state.effects.some((old) => old.id === e.id));
    // Near the end it starts early enough to fit, so this says where it is, not where it was asked for.
    const from = fresh.map((e) => shownItemStart(added.state, { kind: 'effect', id: e.id }) ?? e.start);
    change(`${what.name} added at ${stageClock(from.length ? Math.min(...from) : now)}`, added.state);
    if (fresh.length) onAdded('fx' in what ? null : fresh[0].id, Math.min(...fresh.map((e) => e.start)), Math.max(...fresh.map((e) => e.start + e.duration)));
  };

  // One handler per tile for as long as the panel is open, so an edit doesn't redraw every tile.
  const latest = useRef(place);
  latest.current = place;
  const handlers = useRef(new Map<string, () => void>());
  const pickFx = useCallback((s: FxSpec) => {
    const had = handlers.current.get(s.id) ?? (() => latest.current(s));
    handlers.current.set(s.id, had);
    return had;
  }, []);

  // A transition belongs to the part it leads into, so the first one can't have one.
  const joins = joinsOf(state);
  const join = joinToUse(state, ed.playhead.get());
  const into = state.segments.find((s) => s.id === join?.id) ?? null;
  // After many cuts the places scroll in their own row, so the one in use is brought into it.
  const places = useRef<HTMLDivElement>(null);
  useEffect(() => { places.current?.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); }, [into?.id, tab]);

  const clear = () => setQuery('');
  return (
    <>
      <div className="lib-top">
        <div className="seg3" role="group" aria-label="What to add">
          {([['fx', 'Effects'], ['combos', 'Combos'], ['cuts', 'Transitions']] as const).map(([id, name]) => (
            <button key={id} type="button" aria-pressed={tab === id} onClick={() => setTab(id)}>{name}</button>
          ))}
        </div>
        <Search value={query} onChange={setQuery} label={tab === 'fx' ? `Search ${FX.length} effects` : tab === 'cuts' ? `Search ${TRANSITION_ROWS.length} transitions` : 'Search combos'} />
      </div>
      {query || tab === 'combos' ? null : tab === 'fx'
        ? <Chips label="Kind of effect" all={FX_CHIPS} value={group} onChange={setGroup} />
        : <Chips label="Kind of transition" all={CUT_CHIPS} value={cutGroup} onChange={setCutGroup} />}

      {tab === 'fx' ? (
        <>
          <p className="quiet">Each one lands at the playhead, <At playhead={ed.playhead} />.</p>
          {fx.length ? (
            <Tiles label="Effects">
              {fx.map((s) => <Tile key={s.id} demo={FX_DEMO.get(s.id)!} state={tile} frames={frames} name={s.name} note={s.flashes ? `${s.blurb} It flashes.` : s.blurb} onPick={pickFx(s)} />)}
            </Tiles>
          ) : <Nothing onClear={clear} />}
        </>
      ) : null}

      {tab === 'combos' ? (
        <>
          <p className="quiet">Effects and sounds that belong together, added in one go at <At playhead={ed.playhead} />.</p>
          {combos.length ? (
            <div className="combos">
              {combos.map((c) => (
                <button key={c.id} type="button" onClick={() => place(c)}>
                  <SuIcon name="zap" /><span><b>{c.name}</b>{c.blurb}</span><SuIcon name="plus" size={16} />
                </button>
              ))}
            </div>
          ) : <Nothing onClear={clear} />}
        </>
      ) : null}

      {tab === 'cuts' ? (
        <>
          {state.segments.length < 2 ? (
            <div className="hint">
              <span>A transition goes between two clips. Move the playhead to where you want it, then split.</span>
              <button type="button" className="sec" onClick={ed.handleSplit}>Split at <At playhead={ed.playhead} /></button>
            </div>
          ) : (
            <div className="joins" ref={places}>
              <p className="quiet">Where it goes</p>
              <Chips label="Where it goes" all={joins} value={join!.id} onChange={(id) => { ed.replace((prev) => ({ ...prev, selectedSegmentId: id })); ed.handleSeek(joins.find((j) => j.id === id)!.at); }} />
            </div>
          )}
          {into?.transitionIn ? (
            <button type="button" className="sec" onClick={() => change('Transition removed', { ...state, segments: updateSegment(state.segments, into.id, { transitionIn: null }) })}>Remove the transition</button>
          ) : null}
          {cuts.length ? (
            <Tiles label="Transitions">
              {cuts.map(([id, name]) => (
                <Tile key={id} demo={CUT_DEMO.get(id)!} state={tile} frames={frames} name={name} pressed={into?.transitionIn === id} disabled={!into}
                  onPick={() => into && change(`${name} added`, { ...state, selectedSegmentId: into.id, segments: updateSegment(state.segments, into.id, { transitionIn: id }) })} />
              ))}
            </Tiles>
          ) : <Nothing onClear={clear} />}
        </>
      ) : null}
    </>
  );
}

const ADJUST: ReadonlyArray<[keyof PictureAdjust, string, number]> = [
  ['exposure', 'Brightness', -100], ['contrast', 'Contrast', -100], ['saturation', 'Color', -100], ['vignette', 'Dark edges', 0], ['grain', 'Grain', 0],
];

export function ColorTool({ ed, change }: { ed: Editor; change: Change }) {
  const { state } = ed;
  const [query, setQuery] = useState('');
  const frames = useDemoFrames(ed.videoEl, ed.sourceUrl);
  const tile = useTileState(state);
  const rows = LOOK_ROWS.filter((r) => matches(query, r[1]));
  const moved = ADJUST.some(([key]) => state.adjust[key] !== NEUTRAL_ADJUST[key]);
  return (
    <>
      <div className="lib-top"><Search value={query} onChange={setQuery} label={`Search ${LOOK_ROWS.length} color looks`} /></div>
      {rows.length ? (
        <Tiles label="Color looks">
          {rows.map(([id, name]) => (
            <Tile key={id} demo={LOOK_DEMO.get(id)!} state={tile} frames={frames} name={name} pressed={state.colorLook === id}
              onPick={() => change(id === 'none' ? 'Color look removed' : `${name} color`, { ...state, colorLook: id })} />
          ))}
        </Tiles>
      ) : <Nothing onClear={() => setQuery('')} />}
      <section className="qe-section">
        <div className="row"><h2 className="grow">Picture</h2>
          {moved ? <button type="button" className="sec sm" onClick={() => change('Picture reset', { ...state, adjust: { ...NEUTRAL_ADJUST } })}>Reset</button> : null}
        </div>
        {ADJUST.map(([key, name, min]) => (
          <Fader key={key} label={name} value={Math.round(state.adjust[key] * 100)} min={min} max={100}
            onChange={(v) => ed.tweak(`adjust:${key}`, (prev) => ({ ...prev, adjust: { ...prev.adjust, [key]: v / 100 } }))} />
        ))}
      </section>
    </>
  );
}
