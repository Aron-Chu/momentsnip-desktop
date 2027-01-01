import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, FormEvent } from 'react';
import { getOutputDimensions, totalOutputDuration } from './model';
import type { QuickEditorState } from './model';
import type { WallState } from './formats';
import { outputAtSource, sourceAt, stageClock } from './stageFrame';
import { renderCompositeFrame } from './canvasRenderer';
import { EditRequestError, planPrompt } from './promptPlan';
import type { Proposal } from './promptPlan';
import { availableProvider, translateRequest, type Provider } from './promptModel';
import { SourceVideo } from './SourceVideo';
import './promptEdit.css';

const exampleIcons = [
  'M3 7h14v14M7 3v14h14',
  'M3 5h18v14H3z M3 10h18 M12 5v5',
  'M3 5h18v14H3z M7 11h4m2 0h4M7 15h2m3 0h5',
  'M7 4H4v16h3M17 4h3v16h-3M9 12h6',
];

type Props = {
  state: QuickEditorState;
  wall: WallState;
  sourceAspect: number;
  sourceUrl: string;
  time: number;
  stickers: Map<string, HTMLImageElement>;
  onClose: () => void;
  onApply: (base: QuickEditorState, next: QuickEditorState, changes: readonly string[]) => void;
};

function Frame({ edit, original, sourceUrl, time, stickers }: {
  original?: QuickEditorState;
  edit: QuickEditorState; sourceUrl: string; time: number; stickers: Props['stickers'];
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const comparison = useRef<HTMLCanvasElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const el = video.current!;
    const surface = canvas.current!;
    const target = Math.max(0, Math.min(sourceAt(edit, time), edit.sourceDuration - 0.001));
    // Both compositions use the same decoded frame, even when the edit changes the trim.
    const draw = (output: HTMLCanvasElement, composition: QuickEditorState, at: number) => {
      const ctx = output.getContext('2d');
      if (!ctx) throw new Error('Canvas unavailable');
      const { width, height } = getOutputDimensions(composition.aspect);
      const scale = Math.min(1, 840 / Math.max(width, height));
      output.width = Math.round(width * scale);
      output.height = Math.round(height * scale);
      ctx.scale(output.width / width, output.height / height);
      renderCompositeFrame(ctx, el, el.videoWidth, el.videoHeight, composition, at, { stickersMap: stickers, filterScale: scale });
    };
    const paint = () => {
      if (el.seeking || el.readyState < 2) return;
      try {
        draw(surface, edit, time);
        if (original && comparison.current) draw(comparison.current, original, outputAtSource(original, target));
        setFailed(false);
      } catch {
        setFailed(true);
      }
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
      el.removeEventListener('loadeddata', paint);
      el.removeEventListener('seeked', paint);
    };
  }, [edit, original, sourceUrl, time, stickers]);
  return <>
    <SourceVideo ref={video} src={sourceUrl} onError={() => setFailed(true)} />
    {original && <canvas hidden={failed} ref={comparison} role="img" aria-label="Original frame" />}
    <canvas hidden={failed} ref={canvas} role="img" aria-label={original ? 'Edited frame' : 'Frame preview'} />
    {failed && <span role="alert">Frame unavailable. Try a different time.</span>}
  </>;
}

export default function PromptEdit({ state, wall, sourceAspect, sourceUrl, time, stickers, onApply, onClose }: Props) {
  const id = useId();
  const modal = useRef<HTMLDialogElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [useModel, setUseModel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [text, setText] = useState('');
  const [proposal, setProposal] = useState<Proposal | null>(null);
  const [error, setError] = useState('');
  const [view, setView] = useState<'edit' | 'original' | 'both'>('edit');
  const before = view === 'original';
  const both = view === 'both';
  const [position, setPosition] = useState(time);
  const draft = proposal?.state ?? state;
  const duration = totalOutputDuration(draft);
  const moment = Math.min(position, Math.max(0, duration - 0.001));
  const examples = [
    'Crop to fill, pan to 65%',
    wall.hasCam ? 'Camera on top, camera height 32%' : 'Make this square, warm look',
    'Caption "Watch this", clean pop',
    ...(state.sourceDuration >= 5 && state.segments.length === 1 && state.segments[0].speed === 1 && !state.segments[0].ramp && !state.effects.length ? ['Keep 1 to 5 seconds'] : []),
  ];

  useLayoutEffect(() => {
    const el = modal.current!;
    el.showModal();
    field.current?.focus();
    return () => { el.close(); pending.current?.abort(); };
  }, []);
  useEffect(() => {
    let active = true;
    void availableProvider().then((available) => { if (active) setProvider(available); });
    return () => { active = false; };
  }, []);

  function reset(value: string) {
    pending.current?.abort();
    pending.current = null;
    setBusy(false);
    setText(value);
    setView('edit');
    setProposal(null);
    setError('');
    setPosition(time);
  }
  async function preview(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    reset(text);
    const controller = new AbortController();
    pending.current = controller;
    const timer = window.setTimeout(() => {
      if (pending.current !== controller) return;
      pending.current = null;
      controller.abort();
      setBusy(false);
      setError('Local AI took too long. Turn it off and try an example command.');
    }, 60000);
    setBusy(true);
    try {
      const commands = useModel && provider ? await translateRequest(provider, text, controller.signal) : text;
      if (pending.current !== controller) return;
      controller.signal.throwIfAborted();
      if (useModel && !commands.trim()) {
        throw new EditRequestError((provider === 'desktop' ? 'Desktop' : 'Browser') + ' AI couldn’t match the whole request. Try a frame, look, trim or caption.');
      }
      const next = planPrompt(commands, state, wall, sourceAspect, useModel ? text : undefined);
      setPosition(Math.max(0, outputAtSource(next.state, sourceAt(state, time))));
      setProposal(next);
    } catch (err) {
      if (pending.current === controller) setError(err instanceof EditRequestError ? err.message :
        useModel ? 'Local AI couldn’t return a valid edit. Turn it off and try an example command.' : 'Couldn’t interpret this edit. Try one of the examples.');
    } finally {
      window.clearTimeout(timer);
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  return (
    <dialog ref={modal} className="pe-dialog" aria-labelledby={id} onCancel={(event) => { event.preventDefault(); onClose(); }}>
      <form className="pe-grid" onSubmit={preview}>
        <header className="pe-head">
          <h2 id={id}>Describe an edit</h2>
          <button type="button" aria-label="Close without applying" onClick={onClose}>×</button>
        </header>
        <section className="pe-edit">
          <label htmlFor={id + '-text'}>What should change?</label>
          <textarea ref={field} id={id + '-text'} rows={3} value={text} maxLength={400}
            placeholder="Crop to fill, pan to 65%, warm look"
            onChange={(event) => reset(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                event.currentTarget.form?.requestSubmit();
              }
            }} />
          <p className="pe-muted">{useModel ? 'Only your words go to the on-device model. Check each suggested change before applying.' : 'Use commands separated by commas. “Keep 0:02 to 0:04” leaves only that part of the original. “Cut 0:02 to 0:04” takes it out.'}</p>
          {provider && <label className="pe-toggle">
            <input type="checkbox" checked={useModel} onChange={(e) => { reset(text); setUseModel(e.target.checked); }} />
            Use {provider === 'desktop' ? 'Desktop' : 'browser'} AI to interpret my words
          </label>}
          {!proposal && !busy && !error && <div className="pe-examples">
            <strong>Try an edit</strong>
            {examples.map((example, index) => (
              <button type="button" key={example} onClick={() => { reset(example); field.current?.focus(); }}>
                <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
                  <path d={exampleIcons[index]} />
                </svg>
                {example}
              </button>
            ))}
          </div>}
          <div role="status" className="pe-status">
            {busy && 'Reading your request…'}
            {error && <><p>{error}</p><button type="button" onClick={() => { reset(text); setUseModel(false); field.current?.focus(); }}>Show example commands</button></>}
            {proposal && <>
              <strong>{useModel ? 'AI suggestions' : 'Proposed changes'}</strong>
              <ul>{proposal.changes.map((item) => <li key={item}>{item}</li>)}</ul>
              {proposal.unchanged.length > 0 && <div className="pe-kept">Already set · {proposal.unchanged.join(', ')}</div>}
            </>}
          </div>
        </section>
        <section className="pe-stage" aria-label="Compare frames">
          <div className="pe-labels">
            {(both || before || !proposal) && <span>Current edit</span>}
            {proposal && !before && <span>Proposed edit</span>}
          </div>
          <div className="pe-picture" data-pair={both}>
            <Frame sourceUrl={sourceUrl} edit={before ? state : draft} original={both ? state : undefined} stickers={stickers}
              time={before ? outputAtSource(state, sourceAt(draft, moment)) : moment} />
          </div>
          <input type="range" aria-label="Preview time" aria-valuetext={stageClock(moment)} min={0}
            style={{ '--st-progress': `${duration > 0 ? (moment / duration) * 100 : 0}%` } as CSSProperties}
            max={duration} step={0.01} value={moment} onChange={(e) => setPosition(e.target.valueAsNumber)} />
          <div className="pe-compare">
            <span>{stageClock(moment)} / {stageClock(duration)}</span>
            {proposal && <div className="pe-views">
              <button type="button" aria-pressed={both} onClick={() => setView(both ? 'edit' : 'both')}>Compare</button>
              <button type="button" aria-pressed={before} onClick={() => setView(before ? 'edit' : 'original')}>
                {before ? 'Show edit' : 'Show original'}
              </button>
            </div>}
          </div>
        </section>
        <footer className="pe-actions">
          <button type="button" onClick={onClose}>Cancel</button>
          {proposal ?
            <button className="pe-primary" type="button" onClick={() => onApply(state, proposal.state, proposal.changes)}>Apply edit</button> :
            <button className="pe-primary" type="submit" disabled={!text.trim() || busy}
              title={!text.trim() ? 'Type what should change first' : undefined}>Preview edit</button>}
        </footer>
      </form>
    </dialog>
  );
}
