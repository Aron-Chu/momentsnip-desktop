import { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties } from 'react';
import {
  clamp, getOutputDimensions, outputTimeToSourceTime, segmentSpeedAt, totalOutputDuration,
  type QuickEditorState, type SilenceRegion,
} from './model';
import { outputAtSource, sourceAt, stageClock } from './stageFrame';
import type { WallState } from './formats';
import { renderCompositeFrame } from './canvasRenderer';
import { initialInputs, makeRemix, REMIXES, type Remix, type RemixInputs } from './remix';
import { SourceVideo } from './SourceVideo';
import './remix.css';
import { useTemplateGallery } from './TemplateGallery';

type Props = {
  templates?: boolean;
  state: QuickEditorState;
  wall: WallState;
  sourceUrl: string;
  sourceAspect: number;
  stickers: Map<string, HTMLImageElement>;
  time: number;
  rawSilences: SilenceRegion[];
  hasAudio: boolean;
  onClose: () => void;
  onApply: (base: QuickEditorState, next: QuickEditorState, changes?: string[]) => void;
};

function Range({ label, value, min, max, step, display, onChange }: {
  label: string; value: number; min: number; max: number; step: number;
  display: string; onChange: (value: number) => void;
}) {
  const id = useId();
  return <div className="rm-range">
    <label htmlFor={id}>{label}</label><span>{display}</span>
    <input type="range" id={id} min={min} max={max} step={step} value={value}
      style={{ '--st-progress': (100 * (value - min) / (max - min)) + '%' } as CSSProperties}
      aria-valuetext={display} onChange={e => onChange(e.currentTarget.valueAsNumber)} />
  </div>;
}

type View = 'Remix' | 'Original' | 'Compare';

export default function RemixDialog({ templates = false, state, sourceUrl, time, wall, sourceAspect, stickers, hasAudio, rawSilences, onClose, onApply }: Props) {
  const id = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const output = useRef<HTMLCanvasElement>(null);
  const comparison = useRef<HTMLCanvasElement>(null);
  const thumbnails = useRef<Array<HTMLCanvasElement | null>>([]);
  const nearby = useRef<Set<number> | null>(null);
  const paintCard = useRef<((i: number) => void) | null>(null);
  const [view, setView] = useState<View>('Remix');
  const [options, setOptions] = useState(() => initialInputs(state, wall, sourceAspect));
  // Opens on a remix that would change this clip, not on the look it already has.
  const [choice, setChoice] = useState<Remix>(() => templates ? 'whole' : REMIXES.find(recipe => {
    const { state: next, needs, disabled } = makeRemix(recipe.id, state, wall, sourceAspect, options, hasAudio, rawSilences);
    return next !== state && !needs && !disabled && recipe.id !== 'split';
  })?.id ?? 'whole');
  const [confirmed, setConfirmed] = useState(false);
  const [failed, setFailed] = useState(false);
  const [position, setPosition] = useState(templates?0:time);
  const [playFrom, setPlayFrom] = useState<number | null>(null);
  const remixes = useMemo(() => templates?[]:REMIXES.map(recipe => ({
    ...recipe, proposal: makeRemix(recipe.id, state, wall, sourceAspect, options, hasAudio, rawSilences),
  })), [state, wall, sourceAspect, options, hasAudio, rawSilences, templates]);
  const gallery = useTemplateGallery({visible:templates,state,wall,sourceAspect,thumbs:thumbnails,restart:()=>{
    setPosition(0);setView('Remix');setPlayFrom(null);
  }});
  const proposals=templates?gallery.proposals:remixes;
  const current=templates?gallery.current:remixes.find(r => r.id === choice)!;
  const { state: draft, hint, needs, disabled } = current.proposal;
  const duration = totalOutputDuration(draft);
  const moment = Math.min(position, Math.max(0, duration - 0.001));
  const frameTime = playFrom ?? moment;
  const lastStart = Math.max(0, totalOutputDuration(state) - 1);
  const selectedStart = options.start ?? Math.min(time, lastStart);
  const original = view !== 'Remix';
  const modified = view !== 'Original';

  function update(values: Partial<RemixInputs>) {
    setPlayFrom(null);
    setOptions(previous => ({ ...previous, ...values }));
    setConfirmed(false);
    if (view === 'Original') setView('Remix');
    if (choice === 'opener' && (values.start !== undefined || options.start !== null)) setPosition(0);
  }

  useLayoutEffect(() => {
    const dialog = modal.current!;
    dialog.showModal();
    dialog.querySelector<HTMLButtonElement>('.rm-recipe[aria-pressed=true]')?.focus();
    return () => dialog.close();
  }, []);

  // A full shelf can contain almost 60 video composites. Keep only the visible
  // rows and a small margin decoded. Scrolling must not reset preview playback.
  useLayoutEffect(() => {
    const root = modal.current?.querySelector('.tpl-list');
    if (!templates || !root || typeof IntersectionObserver === 'undefined') return;
    const seen = new Set<number>();
    nearby.current = seen;
    const observer = new IntersectionObserver(entries => {
      if (nearby.current !== seen) return;
      for (const entry of entries) {
        const canvas = entry.target as HTMLCanvasElement;
        const i = thumbnails.current.indexOf(canvas);
        if (i < 0) continue;
        if (entry.isIntersecting) {
          seen.add(i);
          paintCard.current?.(i);
        } else {
          seen.delete(i);
          if (canvas.width > 1) canvas.width = canvas.height = 1;
        }
      }
    }, { root, rootMargin: '72px' });
    thumbnails.current.forEach(canvas => { if (canvas) observer.observe(canvas); });
    return () => { observer.disconnect(); nearby.current = null; };
  }, [templates, proposals]);

  // All stills, including Compare, use one decoder and the same source frame.
  // A timing recipe maps that frame back into the unmodified edit for comparison.
  useLayoutEffect(() => {
    const el = video.current!;
    const target = Math.min(sourceAt(draft, frameTime), state.sourceDuration - 0.001);
    function draw(canvas: HTMLCanvasElement | null, edit: QuickEditorState, at: number, size: number) {
      if (!canvas) return;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      const { width, height } = getOutputDimensions(edit.aspect);
      const scale = Math.min(1, size / Math.max(width, height));
      const w = Math.round(width * scale), h = Math.round(height * scale);
      if (canvas.width !== w) canvas.width = w;
      if (canvas.height !== h) canvas.height = h;
      ctx.setTransform(w / width, 0, 0, h / height, 0, 0);
      renderCompositeFrame(ctx, el, el.videoWidth, el.videoHeight, edit, at, { stickersMap: stickers, filterScale: scale });
    }
    const thumbnail = (i: number) => {
      if (el.seeking || el.readyState < 2) return;
      const edit = proposals[i].proposal.state;
      const source = playFrom === null ? target : el.currentTime;
      const at = edit === draft && playFrom === null ? frameTime : outputAtSource(edit, source);
      try { draw(thumbnails.current[i], edit, at, 200); }
      catch { setFailed(true); }
    };
    paintCard.current = thumbnail;
    if (playFrom !== null) {
      // Only the selected draft moves. Never play raw source sound around mutes or bleeps.
      const start = performance.now();
      let raf = 0;
      let previous = -1;
      let active = true;
      const pause = () => setPlayFrom(null);
      const tick = () => {
        const at = playFrom + (performance.now() - start) / 1000;
        if (at >= duration) {
          setPosition(duration);
          pause();
          return;
        }
        const mapped = outputTimeToSourceTime(draft, at);
        if (mapped.isFrozen || !mapped.segment) el.pause();
        else {
          const rate = clamp(segmentSpeedAt(mapped.segment, mapped.localOut), 0.25, 4);
          if (Math.abs(el.playbackRate - rate) > 0.02) el.playbackRate = rate;
          if (el.paused) void el.play().catch(() => { if (active) pause(); });
        }
        if (!el.seeking && Math.abs(mapped.sourceTime - el.currentTime) > 0.1)
          el.currentTime = mapped.sourceTime;
        if (at - previous >= 1 / 30 && el.readyState >= 2 && !el.seeking) {
          try { draw(output.current, draft, at, 840); }
          catch { setFailed(true); pause(); return; }
          // A card may have entered view while the decoder was seeking.
          nearby.current?.forEach(i => { if (thumbnails.current[i]?.width === 1) thumbnail(i); });
          previous = at;
          setPosition(at);
        }
        raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
      document.addEventListener('visibilitychange', pause);
      return () => {
        active = false;
        paintCard.current = null;
        document.removeEventListener('visibilitychange', pause);
        cancelAnimationFrame(raf);
        el.pause();
      };
    }
    const paint = () => {
      if (el.seeking || el.readyState < 2) return;
      try {
        if (original) draw(comparison.current, state, outputAtSource(state, target), 840);
        if (modified) draw(output.current, draft, frameTime, 840);
        setFailed(false);
        if (nearby.current) nearby.current.forEach(thumbnail);
        else proposals.forEach((_, i) => thumbnail(i));
      } catch { setFailed(true); }
    };
    const seek = () => {
      if (Math.abs(el.currentTime - target) > 0.001) el.currentTime = target;
      else paint();
    };
    el.addEventListener('loadedmetadata', seek);
    el.addEventListener('loadeddata', paint);
    el.addEventListener('seeked', paint);
    if (el.readyState >= 1) seek();
    return () => {
      el.removeEventListener('loadedmetadata', seek);
      paintCard.current = null;
      el.removeEventListener('loadeddata', paint);
      el.removeEventListener('seeked', paint);
    };
  }, [state, draft, frameTime, stickers, proposals, original, modified, playFrom, duration]);

  return <dialog className={'pe-dialog rm-dialog'+(templates?' tpl-dialog':'')} ref={modal} aria-labelledby={id}
    onCancel={e => { e.preventDefault(); onClose(); }}>
    <div className="pe-grid">
      <header className="pe-head">
        <h2 id={id}>{templates?'Templates':'Remix this clip'}</h2>
        <button type="button" aria-label="Close without applying" onClick={onClose}>×</button>
      </header>
      {templates?gallery.gallery:<section className="rm-choices" aria-label="Remix options">
        <div className="rm-recipes">
          {remixes.map((recipe, i) => <button type="button" className="rm-recipe" key={recipe.id}
            aria-label={recipe.name} aria-describedby={id + recipe.id} aria-pressed={choice === recipe.id}
            disabled={!!recipe.proposal.disabled}
            onClick={() => {
              setPlayFrom(null);
              setChoice(recipe.id);
              setPosition(recipe.proposal.focus ?? time);
              setConfirmed(false);
              setView('Remix');
            }}>
            <canvas aria-hidden="true" ref={canvas => { thumbnails.current[i] = canvas; }} />
            <span>{recipe.name}</span>
            <small id={id + recipe.id}>{recipe.proposal.disabled || (
              recipe.id === 'pace' && !recipe.proposal.needs
                ? '−' + (totalOutputDuration(state) - totalOutputDuration(recipe.proposal.state)).toFixed(2) + ' s'
                : recipe.id === 'caption' && recipe.proposal.needs && !state.captions.lines.length
                  ? 'Add your words'
                  : recipe.id === 'opener' && options.start === null ? 'Choose a second' : recipe.hint
            )}</small>
          </button>)}
        </div>
        <div className="rm-controls">
          <p role="status">{hint} {needs}</p>
          {choice === 'crop' && !disabled && <Range label="Crop position" value={options.pan} min={0} max={100} step={1}
            display={options.pan + '%'} onChange={pan => update({ pan })} />}
          {choice === 'split' && !disabled && <>
            <Range label="Camera height" value={options.split} min={20} max={60} step={1}
              display={options.split + '%'} onChange={split => update({ split })} />
            <label className="rm-confirm"><input type="checkbox" checked={confirmed}
              onChange={e => setConfirmed(e.currentTarget.checked)} />Both regions look right</label>
          </>}
          {choice === 'caption' && !state.captions.lines.length && <label>Caption text
            <input type="text" value={options.text} maxLength={100} onChange={e => update({ text: e.currentTarget.value })} />
          </label>}
          {choice === 'pace' && !disabled && <Range label="Keep at each edge" value={options.pad} min={80} max={300}
            step={10} display={options.pad + ' ms'} onChange={pad => update({ pad })} />}
          {choice === 'opener' && !disabled && <>
            <label>Opening title
              <input type="text" maxLength={56} value={options.title} onChange={e => update({ title: e.currentTarget.value })} />
            </label>
            <Range label="Highlight start" min={0} max={lastStart} step={0.01} value={selectedStart}
              display={stageClock(selectedStart)} onChange={start => update({ start })} />
            {options.start === null && <button className="rm-select" type="button"
              onClick={() => update({ start: Math.min(moment, lastStart) })}>Use this frame</button>}
          </>}
        </div>
      </section>}
      <section className="pe-stage" aria-label={templates?'Template preview':'Remix preview'}>
        <div className="pe-labels">{original && <span>Original</span>}{modified && <span>{current.name}</span>}</div>
        <div className="pe-picture" data-pair={view === 'Compare'}>
          <SourceVideo ref={video} src={sourceUrl} onError={() => setFailed(true)} />
          {original && <canvas ref={comparison} role="img" hidden={failed} aria-label="Original frame" />}
          {modified && <canvas ref={output} role="img" hidden={failed} aria-label={templates?'Template frame':'Remix frame'} />}
          {failed && <span role="alert">Frame unavailable. Try a different time.</span>}
        </div>
        <div className="rm-transport">
          <button type="button" disabled={failed} onClick={() => {
            setView('Remix');
            setPlayFrom(playFrom === null ? (moment >= duration - 0.05 ? 0 : moment) : null);
          }}>{playFrom === null ? 'Play muted' : 'Pause'}</button>
          <Range label="Preview time" value={moment} min={0} max={duration} step={0.01}
            display={stageClock(moment) + ' / ' + stageClock(duration)}
            onChange={at => { setPlayFrom(null); setPosition(at); }} />
        </div>
        <div className="pe-compare">
          <div className="pe-views">{(['Remix', 'Original', 'Compare'] as const).map(label =>
            <button type="button" key={label} aria-pressed={view === label} onClick={() => { setPlayFrom(null); setView(label); }}>{label==='Remix'&&templates?'Template':label}</button>)}</div>
        </div>
      </section>
      <footer className="pe-actions">
        <button type="button" onClick={onClose}>Close</button>
        <button type="button" className="pe-primary"
          disabled={failed || (templates && gallery.blocked) || !!needs || !!disabled || draft === state || (choice === 'split' && !confirmed)}
          title={templates && gallery.saving ? 'Finish or cancel saving first' : undefined}
          onClick={() => onApply(state, draft, templates ? gallery.changes : [current.name])}>
            {!templates?'Apply remix':gallery.timed?'Apply look and cuts':'Apply look'}</button>
      </footer>
    </div>
  </dialog>;
}
