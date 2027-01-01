import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { renderCompositeFrame } from '../features/quickEditor/canvasRenderer';
import { placedBoxes } from '../features/quickEditor/formats';
import { matches } from '../features/quickEditor/fx/catalog';
import { getOutputDimensions, totalOutputDuration, type QuickEditorState } from '../features/quickEditor/model';
import { stageClock } from '../features/quickEditor/stageFrame';
import { collection, savedTemplates, templateStoreKey, templateVariant, timingPlan, withPlaced, type Card } from '../features/quickEditor/templates';
import type { Editor } from '../pages/QuickEditor';
import { SuIcon } from './icons';
import { Tiles, useDemoFrames, type DemoFrames } from './media';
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

/* The small pictures are drawn a few at a time, so the page stays quick while they fill in. */
const waiting = new Set<() => void>();
let drawing = 0;
const drawSome = () => {
  const until = performance.now() + 8;
  for (const draw of waiting) {
    waiting.delete(draw);
    draw();
    if (performance.now() > until) break;
  }
  drawing = waiting.size ? requestAnimationFrame(drawSome) : 0;
};
const drawSoon = (draw: () => void) => {
  waiting.add(draw);
  drawing ||= requestAnimationFrame(drawSome);
  return () => { waiting.delete(draw); };
};

/** One look on the person's own frame, drawn once per change. */
function LookPicture({ card, state, frames, width }: { card: Card; state: QuickEditorState; frames: DemoFrames; width: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const watch = new IntersectionObserver((seen) => setNear(seen[seen.length - 1].isIntersecting), { rootMargin: '200px' });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  const size = getOutputDimensions(card.recipe.frame?.aspect ?? state.aspect);
  useLayoutEffect(() => {
    if (!near || !frames) return;
    const draw = () => {
      const el = ref.current;
      const ctx = el?.getContext('2d');
      if (!el || !ctx) return;
      const look = templateVariant(state, card.recipe).state;
      const out = getOutputDimensions(look.aspect);
      ctx.setTransform(el.width / out.width, 0, 0, el.height / out.height, 0, 0);
      try { renderCompositeFrame(ctx, frames.a, frames.a.width, frames.a.height, look, 0.6, { filterScale: el.width / out.width }); } catch { /* The name still says what it is. */ }
      el.dataset.drawn = '';
    };
    return drawSoon(draw);
  }, [near, state, card, frames, width, size.width, size.height]);
  return <canvas ref={ref} width={width} height={Math.round((width * size.height) / size.width)} aria-hidden="true" />;
}

/** The look a link or a search names, when there is one by that name. */
export const lookNamed = (id: string): { name: string; description: string } | null => {
  const card = [...saved(), ...collection].find((c) => c.id === id);
  return card ? { name: card.recipe.name, description: card.description } : null;
};

/** The same edit, whatever its pieces are called inside. */
const sameEdit = (a: QuickEditorState, b: QuickEditorState) => {
  const plain = (state: QuickEditorState) => JSON.stringify(state, (key, value) => (key === 'id' ? undefined : value));
  return plain(a) === plain(b);
};

/** The look that was pressed: what is in it, and the button that uses it. */
function Picked({ ed, card, camera, change, onDone }: { ed: Editor; card: Card; camera: boolean; change: Change; onDone: () => void }) {
  const { state } = ed;
  const variant = useMemo(() => templateVariant(state, card.recipe), [state, card]);
  // With the camera still to be shown there is a next step, so the button stays.
  const placing = needsCamera(card) && !camera;
  const used = useMemo(() => !placing && !variant.disabled && sameEdit(state, variant.state), [state, variant, placing]);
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
      {frame || !cuts ? <button type="button" className={used ? 'sec' : 'pri'} disabled={Boolean(variant.disabled)} aria-disabled={used || undefined} onClick={() => { if (!used) apply(false); }}>{used ? 'In use' : 'Use this look'}</button> : null}
      {cuts ? <button type="button" className={frame ? 'sec' : 'pri'} onClick={() => apply(true)}>{frame ? `Also cut it to ${short} s` : `Cut it to ${short} s`}</button> : null}
    </span>
  );
  return (
    <section className="lk-bar" aria-label="The look you picked">
      <details className="lk-what">
        <summary><h3>{card.recipe.name}</h3>{cuts ? <small>With its cuts: {short} s</small> : null}<span>What’s in it</span><SuIcon name="chev" size={16} /></summary>
        <div>
        <p>{card.description}</p>
        {frame || cuts ? (
          <dl className="facts">
            {frame ? <div><dt>Shape</dt><dd>{SHAPE[frame.aspect]}</dd></div> : null}
            {frame ? <div><dt>Layout</dt><dd>{LAYOUT[frame.layout]}</dd></div> : null}
            {frame ? <div><dt>Captions</dt><dd>{CAPTION[frame.caption] ?? frame.caption.charAt(0).toUpperCase() + frame.caption.slice(1).replace(/_/g, ' ')}</dd></div> : null}
            {frame ? <div><dt>Effects</dt><dd>{fx ? `${fx} added` : 'None'}</dd></div> : null}
            {cuts ? <div><dt>Cuts</dt><dd className="lk-cuts">{plan!.text}</dd></div> : null}
          </dl>
        ) : null}
        {state.captions.lines.length || !frame ? null : <p className="lk-words">“Your words here” stands in for your captions. They show in this style once you make or type some.</p>}
        </div>
      </details>
      {plan && !cuts ? <p className="lk-cuts lk-note">Only the look changes here. Its cuts can’t be used: {plan.disabled!.charAt(0).toLowerCase()}{plan.disabled!.slice(1)}</p> : null}
      {placing ? <p className="lk-note">This one puts your camera in its own box. You’ll show Tiltup where the camera is next.</p> : null}
      {variant.disabled ? <p>{variant.disabled}</p> : null}
      {use}
    </section>
  );
}

/** Every look as a tool beside Layout: drawn on this clip, with the one picked and the button that uses it always in reach. */
export default function LooksTool({ ed, change, id, setId, onDone }: { ed: Editor; change: Change; id: string; setId: (id: string) => void; onDone: () => void }) {
  const { state } = ed;
  const [mine] = useState(saved);
  // Every look is drawn and used with the camera where this clip has it.
  const placed = useMemo(() => placedBoxes(state, ed.wall), [state, ed.wall]);
  const all = useMemo(() => [...mine, ...collection].map((c) => ({ ...c, recipe: withPlaced(c.recipe, placed) })), [mine, placed]);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<Group>('All');
  const root = useRef<HTMLDivElement>(null);
  // A link or the last visit can name one far down the list.
  useEffect(() => {
    const panel = root.current?.closest('.panel');
    const grid = root.current?.querySelector('.lkgrid');
    const tile = grid?.querySelector('[aria-pressed="true"]')?.getBoundingClientRect();
    const first = grid?.querySelector('[aria-pressed]')?.getBoundingClientRect();
    const bar = root.current?.querySelector('.lk-bar')?.getBoundingClientRect();
    // Only this list moves. On a short window the editor around it scrolls too, and it stays where it is.
    if (tile && first && bar && tile.top > first.top + 1 && tile.top > bar.top - 60) panel?.scrollBy({ top: tile.top - first.top });
    // A phone's sheet is short: it opens on the looks, with the search a pull away above them.
    else if (panel && panel.clientHeight < 340) panel.scrollTop += (panel.querySelector('.lk-top .tabs')?.getBoundingClientRect().top ?? 0) - (panel.querySelector('.shut')?.getBoundingClientRect().bottom ?? 0);
  }, []);
  const frames = useDemoFrames(ed.videoEl, ed.sourceUrl);
  const shown = useMemo(() => withSampleWords(state), [state]);
  const groups: Group[] = ['All', ...(mine.length ? ['Saved' as const] : []), 'Story', 'Action', 'Social', 'Stream', 'Retro', 'Party'];
  // The shape being made comes first. The others are still there, further down.
  const fits = (c: Card) => Number(!c.recipe.frame || c.recipe.frame.aspect === state.aspect);
  const rows = all.filter((c) => (query || group === 'All' || c.group === group) && matches(query, c.recipe.name, c.group, c.description)).sort((a, b) => fits(b) - fits(a));
  const card = all.find((c) => c.id === id);
  return (
    <div className="looks" ref={root}>
      <section className="lk-list" aria-label="All looks">
        <div className="lk-top">
          <Search value={query} onChange={setQuery} label={`Search ${all.length} looks`} />
          {query ? null : <Chips label="Kind of look" all={groups.map((g) => ({ id: g, name: g }))} value={group} onChange={setGroup} />}
        </div>
        {rows.length ? (
          <Tiles label="Looks" className="lkgrid">
            {rows.map((c) => (
              <button key={c.id} type="button" aria-pressed={c.id === id} onClick={() => setId(c.id)}>
                <span className="lk-pic"><LookPicture card={c} state={shown} frames={frames} width={270} />{needsCamera(c) && !placed.camera ? <em>Needs your camera</em> : null}</span>{c.recipe.name}
              </button>
            ))}
          </Tiles>
        ) : (
          <div className="none"><b>No looks match</b><p>Try story, stream or party.</p><button type="button" className="sec" onClick={() => setQuery('')}>Show every look</button></div>
        )}
        <div className="lk-more">
          <p className="quiet">Shown on your clip at {stageClock(ed.playhead.get())}.</p>
          <button type="button" className="sec sm" title="Save your own templates, import them and fit their timing" onClick={() => ed.openProposal('templates')}><SuIcon name="folder" size={16} />Your templates</button>
        </div>
      </section>
      {card ? <Picked key={card.id} ed={ed} card={card} camera={Boolean(placed.camera)} change={change} onDone={onDone} /> : null}
    </div>
  );
}
