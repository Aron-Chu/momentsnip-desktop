import { useEffect, useMemo, useRef, useState } from 'react';
import { renderCompositeFrame } from '../features/quickEditor/canvasRenderer';
import { placedBoxes } from '../features/quickEditor/formats';
import { matches } from '../features/quickEditor/fx/catalog';
import { getOutputDimensions, totalOutputDuration, type QuickEditorState } from '../features/quickEditor/model';
import { stageClock } from '../features/quickEditor/stageFrame';
import { collection, savedTemplates, templateStoreKey, templateVariant, timingPlan, withPlaced, type Card } from '../features/quickEditor/templates';
import type { Editor } from '../pages/QuickEditor';
import { SuIcon } from './icons';
import { Tiles, useDemoFrames, type DemoFrames } from './media';
import { NoClip } from './Front';
import { Chips, Search, type Change } from './parts';

type Group = 'All' | Card['group'];
const SHAPE = { '9:16': 'Tall', '1:1': 'Square', '16:9': 'Wide' } as const;
const LAYOUT: Record<QuickEditorState['layoutMode'], string> = {
  fill_crop: 'Fills the frame', blur_fit: 'Whole picture, soft surround', stacked_cam_top: 'Camera on top', stacked_game_top: 'Camera below', pip_corner: 'Camera in a corner',
};
const CAPTION: Record<string, string> = { clean: 'Plain', pop: 'Pop', bar: 'On a bar', highlight: 'Highlighted' };

function saved(): Card[] {
  let raw: string | null = null;
  try { raw = localStorage.getItem(templateStoreKey); } catch { /* No storage, so nothing saved. */ }
  return savedTemplates(raw).map((recipe, i) => ({ id: `saved-${i}`, recipe, group: 'Saved', description: 'One you saved.' }));
}

/** A line to stand in for theirs, so the caption style shows before there are any words. */
const withSampleWords = (state: QuickEditorState): QuickEditorState => (state.captions.lines.length ? state : {
  ...state, captions: { ...state.captions, enabled: true, lines: [{ id: 'sample', start: 0, end: 600, text: 'Your words here' }] },
});
const CAMERA_LAYOUTS: ReadonlyArray<QuickEditorState['layoutMode']> = ['stacked_cam_top', 'stacked_game_top', 'pip_corner'];
const needsCamera = (card: Card) => Boolean(card.recipe.frame && CAMERA_LAYOUTS.includes(card.recipe.frame.layout));

/** One look on the person's own frame, drawn once per change. */
function LookPicture({ card, state, frames, width, label }: { card: Card; state: QuickEditorState; frames: DemoFrames; width: number; label?: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(Boolean(label));
  useEffect(() => {
    const el = ref.current;
    if (!el || label) return;
    const watch = new IntersectionObserver((seen) => setNear(seen[seen.length - 1].isIntersecting), { rootMargin: '200px' });
    watch.observe(el);
    return () => watch.disconnect();
  }, [label]);
  const look = useMemo(() => (near ? templateVariant(state, card.recipe).state : null), [near, state, card]);
  const size = getOutputDimensions((look ?? state).aspect);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx || !look || !frames || !ref.current) return;
    const out = getOutputDimensions(look.aspect);
    const { width: w, height: h } = ref.current;
    ctx.setTransform(w / out.width, 0, 0, h / out.height, 0, 0);
    try { renderCompositeFrame(ctx, frames.a, frames.a.width, frames.a.height, look, 0.6, { filterScale: w / out.width }); } catch { /* The name still says what it is. */ }
  }, [look, frames, width, size.width]);
  return <canvas ref={ref} width={width} height={Math.round((width * size.height) / size.width)} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} />;
}

export default function Looks({ ed, change, id, setId, onOpen, onDone }: { ed: Editor; change: Change; id: string; setId: (id: string) => void; onOpen: () => void; onDone: () => void }) {
  const { state } = ed;
  const [mine] = useState(saved);
  // Every look is drawn and used with the camera where this clip has it.
  const placed = useMemo(() => placedBoxes(state, ed.wall), [state, ed.wall]);
  const all = useMemo(() => [...mine, ...collection].map((c) => ({ ...c, recipe: withPlaced(c.recipe, placed) })), [mine, placed]);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<Group>('All');
  const frames = useDemoFrames(ed.videoEl, ed.sourceUrl);
  const shown = useMemo(() => withSampleWords(state), [state]);
  if (!ed.sourceFile) return <div className="place"><NoClip title="See every look on your own clip" onOpen={onOpen}>A look sets the layout, captions and effects in one go. You can change any of it after.</NoClip></div>;
  const groups: Group[] = ['All', ...(mine.length ? ['Saved' as const] : []), 'Story', 'Action', 'Social', 'Stream', 'Retro', 'Party'];
  // The shape being made comes first. The others are still there, further down.
  const fits = (c: Card) => Number(!c.recipe.frame || c.recipe.frame.aspect === state.aspect);
  const rows = all.filter((c) => (query || group === 'All' || c.group === group) && matches(query, c.recipe.name, c.group, c.description)).sort((a, b) => fits(b) - fits(a));
  const card = all.find((c) => c.id === id) ?? all[0];
  const variant = templateVariant(state, card.recipe);
  const frame = card.recipe.frame;
  const fx = card.recipe.fx?.length ?? 0;
  const plan = timingPlan(state, card.recipe);
  // A look that comes with cuts offers both, and says what would go before either is pressed.
  const cuts = Boolean(plan && !plan.disabled);
  const apply = (timed: boolean) => {
    const next = timed ? templateVariant(state, card.recipe, '', true) : variant;
    change(timed ? `${card.recipe.name} look with its cuts` : `${card.recipe.name} look`, next.state);
    if (timed) ed.playhead.set(0);
    onDone();
  };
  const short = cuts ? totalOutputDuration(templateVariant(state, card.recipe, '', true).state).toFixed(1) : '';
  // The look is the main thing. Taking footage out is a second choice, with the length it leaves.
  const use = (
    <span className="lk-use">
      {frame || !cuts ? <button type="button" className="pri" disabled={Boolean(variant.disabled)} onClick={() => apply(false)}>Use this look</button> : null}
      {cuts ? <button type="button" className={frame ? 'sec' : 'pri'} onClick={() => apply(true)}>{frame ? `Also cut it to ${short} s` : `Cut it to ${short} s`}</button> : null}
    </span>
  );
  return (
    <div className="place looks">
      <section className="lk-main" aria-label={card.recipe.name}>
        <div className="lk-tall"><LookPicture card={card} state={shown} frames={frames} width={540} label={`Your clip in ${card.recipe.name}`} /></div>
        <div className="lk-copy">
          <h1>{card.recipe.name}</h1>
          <p>{card.description}</p>
          {frame ? (
            <dl className="facts">
              <div><dt>Shape</dt><dd>{SHAPE[frame.aspect]}</dd></div>
              <div><dt>Layout</dt><dd>{LAYOUT[frame.layout]}</dd></div>
              <div><dt>Captions</dt><dd>{CAPTION[frame.caption] ?? frame.caption.charAt(0).toUpperCase() + frame.caption.slice(1).replace(/_/g, ' ')}</dd></div>
              <div><dt>Effects</dt><dd>{fx ? `${fx} added` : 'None'}</dd></div>
            </dl>
          ) : null}
          {plan ? <p className="lk-cuts">{cuts ? plan.text : `Only the look changes here. Its cuts can’t be used: ${plan.disabled!.charAt(0).toLowerCase()}${plan.disabled!.slice(1)}`}</p> : null}
          {needsCamera(card) && !placed.camera ? <p className="lk-cuts">This one puts your camera in its own box. You’ll show Tiltup where the camera is next.</p> : null}
          {use}
          {variant.disabled ? <p className="quiet">{variant.disabled}</p> : null}
        </div>
      </section>
      <section className="lk-list" aria-label="All looks">
        <div className="lk-top">
          <Search value={query} onChange={setQuery} label={`Search ${all.length} looks`} />
          {query ? null : <Chips label="Kind of look" all={groups.map((g) => ({ id: g, name: g }))} value={group} onChange={setGroup} />}
        </div>
        {rows.length ? (
          <Tiles label="Looks" className="lkgrid">
            {rows.map((c) => (
              <button key={c.id} type="button" aria-pressed={c.id === card.id} onClick={() => setId(c.id)}>
                <span className="lk-pic"><LookPicture card={c} state={shown} frames={frames} width={270} />{needsCamera(c) && !placed.camera ? <em>Needs your camera</em> : null}</span>{c.recipe.name}
              </button>
            ))}
          </Tiles>
        ) : (
          <div className="none"><b>No looks match</b><p>Try story, stream or party.</p><button type="button" className="sec" onClick={() => setQuery('')}>Show every look</button></div>
        )}
        <div className="lk-more">
          <p className="quiet">Shown on your clip at {stageClock(ed.playhead.get())}.{state.captions.lines.length ? '' : ' “Your words here” stands in for your captions.'}</p>
          <button type="button" className="sec sm" title="Save your own templates, import them and fit their timing" onClick={() => ed.openProposal('templates')}><SuIcon name="folder" size={16} />Your templates</button>
        </div>
      </section>
      <div className="lk-bar"><b>{card.recipe.name}{cuts ? <small>{plan!.text.split('. ')[0]}</small> : null}</b>{use}</div>
    </div>
  );
}
