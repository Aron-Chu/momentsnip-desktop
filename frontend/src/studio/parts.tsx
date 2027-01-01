import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import type { AutoCaptionStatus } from '../features/quickEditor/autoCaptions';
import { captioning } from '../features/quickEditor/captionNews';
import { AUTO_CAPTIONS } from '../features/quickEditor/Loadout';
import SourceCropStage from '../features/quickEditor/SourceCropStage';
import { boxWords, confirmBoxes } from '../features/quickEditor/formats';
import type { NormalizedRect, QuickEditorState } from '../features/quickEditor/model';
import { usePlayheadTime } from '../features/quickEditor/playhead';
import { placeGame, stageClock, visibleGameRect } from '../features/quickEditor/stageFrame';
import type { Editor } from '../pages/QuickEditor';
import { boxShapes, heldShape, keptPart } from './frame';
import { SuIcon, type IconName } from './icons';
import { Mirror, useRepaint } from './media';
import { reply, type Heard, type Reply } from './request';
import type { Act, Said } from './say';

export type Place = 'clips' | 'editor' | 'looks' | 'check' | 'post';
/** One undo step, said out loud with an Undo beside it. */
export type Change = (text: string, next: QuickEditorState) => void;

export function Switch({ icon, title, note, on, disabled, className = '', onChange }: {
  icon: IconName; title: string; note: string; on: boolean; disabled?: boolean; className?: string; onChange: (on: boolean) => void;
}) {
  return (
    <button type="button" className={`fix ${className}`} role="switch" aria-checked={on} disabled={disabled} onClick={() => onChange(!on)}>
      <SuIcon name={icon} />
      <span><b>{title}</b>{note}</span>
      <i className="sw" aria-hidden="true" />
    </button>
  );
}

/** Hands the keyboard to `next` when the control that had it goes away. `now` changes when that happens. */
export function useHandOver(now: unknown, next: () => HTMLElement | null | undefined) {
  const had = useRef(false);
  const find = useRef(next);
  find.current = next;
  useLayoutEffect(() => {
    if (!had.current || document.activeElement !== document.body) return;
    had.current = false;
    find.current()?.focus({ preventScroll: true });
  }, [now]);
  return { onFocus: () => { had.current = true; }, onBlur: () => { had.current = false; } };
}

/** This build can make captions, and the clip has sound to make them from. */
export const canCaption = (ed: Editor): boolean => AUTO_CAPTIONS && Boolean(ed.sourceAudio);

/** Says out loud how it is going, without reading out every percent. */
export function CaptionNews({ status }: { status: AutoCaptionStatus }) {
  const { busy, text } = captioning(status);
  return <span className="sr-only" role="status">{busy ? (status.state === 'transcribing' ? 'Listening to your clip' : 'Getting the captions ready') : text ?? (status.state === 'done' ? 'The captions are in.' : '')}</span>;
}

export function Search({ value, onChange, label }: { value: string; onChange: (value: string) => void; label: string }) {
  return (
    <label className="q">
      <SuIcon name="search" size={16} />
      <input type="search" value={value} aria-label={label} placeholder={label} autoComplete="off" spellCheck={false} maxLength={80} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

export function Chips<T extends string>({ label, all, value, onChange }: {
  label: string; all: ReadonlyArray<{ id: T; name: string; count?: number }>; value: T; onChange: (id: T) => void;
}) {
  return (
    <div className="tabs" role="group" aria-label={label}>
      {all.map((row) => (
        <button key={row.id} type="button" aria-pressed={row.id === value} onClick={() => onChange(row.id)}>
          {row.name}{row.count === undefined ? null : <> <em>{row.count}</em></>}
        </button>
      ))}
    </div>
  );
}

const PLAIN_WORDS: Record<string, string> = {
  'Camera + HUD': 'Camera and score', 'Needs a camera box': 'Needs your camera', 'Needs a HUD box': 'Needs the score', 'Needs camera and HUD boxes': 'Needs camera and score', 'Both boxes placed': 'Both placed',
};
/** Layout names and what they need, without the editor's own words for them. */
export const plain = (text: string): string => PLAIN_WORDS[text] ?? text;

/** The playhead's time, on its own, so only these few characters change as it moves. */
export function At({ playhead }: { playhead: Editor['playhead'] }) {
  return <>{stageClock(usePlayheadTime(playhead))}</>;
}

/** A clip as it was and as it is now. */
export function Pair({ wide, tall }: { wide: string | null; tall: string | null }) {
  return (
    <span className="pair" aria-hidden="true">
      {wide ? <img src={wide} alt="" /> : <i><SuIcon name="play" /></i>}
      {tall ? <img src={tall} alt="" /> : <i />}
    </span>
  );
}

/** The edit as an app would show it, with the buttons that sit on top. */
/** The apps a clip is made for. Each puts its buttons and words in its own place. */
export const FEEDS = [['tiktok', 'TikTok'], ['shorts', 'Shorts'], ['reels', 'Reels']] as const;
export type FeedApp = typeof FEEDS[number][0];

export function Feed({ ed, title, app = 'tiktok' }: { ed: Editor; title: string; app?: FeedApp }) {
  return (
    <div className="feed" data-app={app}>
      <Mirror from={ed.previewCanvasRef} state={ed.state} videoEl={ed.videoEl} playhead={ed.playhead} label="Your edit in a feed" />
      <div className="fd-r" aria-hidden="true">{app === 'tiktok' ? <i className="fd-me" /> : null}<SuIcon name="heart" size={26} /><SuIcon name="chat" size={26} /><SuIcon name="share" size={26} />{app === 'shorts' ? null : <i className="fd-disc" />}</div>
      <div className="fd-b" aria-hidden="true">{app === 'tiktok' ? <b>Your account</b> : <b><i className="fd-me" />Your account<em>{app === 'shorts' ? 'Subscribe' : 'Follow'}</em></b>}<span>{title || 'Your title'}</span><small><SuIcon name="sound" size={13} />Original sound</small></div>
    </div>
  );
}

/** Where a typed request can lead that isn't a change to the video. */
export type Ways = { ed: Editor; captions: () => void; tool: (tool: 'layout' | 'captions' | 'sound') => void; post: () => void; save: () => void; /** What it went back to, or null when nothing had been changed. */ reset: () => QuickEditorState | null };
export type Next = { label: string; icon?: IconName; run: () => void; /** It isn’t what most people are here to press. */ soft?: true };

/** A question a request came back with, and where the playhead was when it was asked. */
export type Question = Pick<Said, 'missed' | 'unsure' | 'ways' | 'waits' | 'marks'> & { at: number };
export const question = ({ missed, unsure, ways, waits, marks }: Omit<Question, 'at'>, at: number): Question | undefined => (unsure || ways?.length || waits ? { missed, unsure, ways, waits, marks, at } : undefined);
/** The buttons that answer it. The edit waits until one is pressed, or typed. */
export const answers = (q: Question, run: (text: string, sure: boolean, at: number) => void, leave: () => void): Next[] => [
  ...(q.unsure ? [{ label: 'Yes, do that', icon: 'tick' as const, run: () => run(q.unsure!, true, q.at) }] : (q.ways ?? []).map((w) => ({ label: w.label, run: () => run(w.say, false, q.at) }))),
  { label: q.unsure ? 'No, leave it' : 'Leave it', run: leave, soft: true },
];
/** Whatever is typed while a question waits is read as its answer first. */
export const answered = (q: Question | undefined, typed: string, at: number, run: (text: string) => Heard): Reply => (q ? reply(q, typed, at, run) : null);
/** An answer to type, shown in the empty box. */
export const example = (q: Question | undefined): string | undefined => {
  const { n, rate, part, act, words } = q?.waits ?? {};
  return n ? '2 seconds' : rate ? '2x' : part ? '5 to 9' : act ? 'Keep it' : words ? 'Wait for it' : q?.unsure ? 'Yes' : q?.ways?.[0]?.label;
};
export const LEFT = 'OK. Nothing was changed.';

/** What each edit was called when it was made, so Undo can say what it took back. */
export const called = new WeakMap<QuickEditorState, string>();

/** Does what was asked when that is safe to do at once, or offers the button for it. `did` means the same request also changed the video. */
export function follow(act: Act | undefined, did: boolean, { ed, captions, tool, post, save, reset }: Ways): { line?: string; next?: Next; /** The edit the line is about, when it isn't the one on screen now. */ about?: QuickEditorState } {
  switch (act) {
    case 'undo':
      if (did) return {};
      if (!ed.history.past.length) return { line: 'There’s nothing to undo.' };
      ed.undo();
      return { line: called.has(ed.state) ? `Undone: ${called.get(ed.state)}.` : 'Undone.', about: ed.history.past[ed.history.past.length - 1] };
    case 'reset': {
      if (did) return {};
      const about = reset();
      return about ? { line: 'Back to how it started. Undo brings your changes back.', about } : { line: 'It’s already how it started.' };
    }
    case 'save':
      if (ed.cannotMake || !ed.timelineReady()) return { line: ed.cannotMake || 'It can’t be saved just yet. Try again in a moment.' };
      // The change just made isn't in the edit until the next paint, so that one waits for a press.
      if (did) return { next: { label: 'Save the video', icon: 'down', run: save } };
      save();
      return { line: `Saving it now, at ${ed.state.fps} frames a second.` };
    case 'offerSave': return ed.cannotMake || !ed.timelineReady() ? {} : { next: { label: did ? 'Save the video' : 'Save it as it is', icon: 'down', run: save } };
    case 'post': return { next: { label: 'Write the post', icon: 'send', run: post } };
    case 'captions':
      // It wasn’t asked for here, so the button is only offered where it would really make them.
      if (did && !canCaption(ed)) return {};
      return { next: ed.state.captions.lines.length ? { label: 'Open the captions', icon: 'cap', run: () => tool('captions') }
        : canCaption(ed) ? { label: 'Make captions', icon: 'cap', run: captions } : { label: 'Type captions', icon: 'cap', run: () => tool('captions') } };
    case 'camera': return { ...(did ? { line: 'Is that your camera? If it isn’t, show where it is.' } : {}), next: { label: 'Show where it is', icon: 'user', run: () => tool('layout') } };
    case 'music': return { next: { label: 'Choose the music', icon: 'sound', run: () => tool('sound') } };
    case 'sticker': return { next: { label: 'Choose a sticker', icon: 'plus', run: () => tool('layout') } };
    default: return {};
  }
}

/** The answer to a typed request, and the buttons that take it further. */
export function Answer({ lines, next = [] }: { lines: readonly string[]; next?: readonly Next[] }) {
  return (
    <>
      {lines.length ? <ul>{lines.map((line) => <li key={line}>{line}</li>)}</ul> : null}
      {next.length ? <div className="reply-do">{next.map((n) => <button key={n.label} type="button" className={n.soft ? 'sec sm soft' : 'sec sm'} onClick={n.run}>{n.icon ? <SuIcon name={n.icon} size={16} /> : null}{n.label}</button>)}</div> : null}
    </>
  );
}

/** The original as it is on screen now, with nothing drawn over it. */
export function SourceView({ ed, on = true, label }: { ed: Editor; on?: boolean; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useRepaint(ed, () => {
    const video = ed.videoEl;
    const canvas = ref.current;
    if (!video || !canvas || video.readyState < 2 || video.videoWidth < 2) return;
    const w = Math.min(960, video.videoWidth);
    const h = Math.round((w * video.videoHeight) / video.videoWidth);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    canvas.getContext('2d')?.drawImage(video, 0, 0, w, h);
  }, on, [ed.sourceUrl, on]);
  return <canvas ref={ref} className="srcview" role="img" aria-label={label} style={{ aspectRatio: ed.sourceAspect || 16 / 9 } as CSSProperties} />;
}

/** Shows the original in place of the picture, at the same moment. Held, it shows until it is let go. Pressed once, it stays until it is pressed again. */
export function Peek({ on, setOn, className = '' }: { on: boolean; setOn: (on: boolean) => void; className?: string }) {
  const press = useRef<{ at: number; was: boolean } | null>(null);
  const up = (gone: boolean) => {
    const { at, was } = press.current ?? { at: 0, was: false };
    press.current = null;
    if (was || gone || performance.now() - at > 350) setOn(false);
  };
  return (
    <button type="button" className={`peek ${className}`} aria-label="Show original" aria-pressed={on} title="Hold it to look, or press it to keep the original up"
      onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); press.current = { at: performance.now(), was: on }; setOn(true); }}
      onPointerUp={() => { if (press.current) up(false); }} onPointerCancel={() => { if (press.current) up(true); }}
      onContextMenu={(e) => { if (press.current) e.preventDefault(); }}
      onClick={(e) => { if (e.detail === 0) setOn(!on); }}>
      <SuIcon name="eye" size={16} /><span className="not-phone">Show original</span><span className="on-phone">Original</span>
    </button>
  );
}

/** The original with the boxes that say what goes where. Always there, so it never takes focus. */
const BOX_NAMES = { cam: 'Camera', game: 'Main', hud: 'Score' };

/** The finished picture, held and dragged to choose which part of the original fills it. A press that doesn't move plays it. */
export function MovePicture({ state, sourceAspect, playing, onStart, onMove, onTap }: {
  state: QuickEditorState; sourceAspect: number; playing: boolean;
  onStart: () => void; onMove: (place: (prev: QuickEditorState) => QuickEditorState, live: boolean) => void; onTap: () => void;
}) {
  const grip = useRef<{ x: number; y: number; from: NormalizedRect; moved: boolean } | null>(null);
  const [dragging, setDragging] = useState(false);
  const shown = state.layoutMode === 'fill_crop' || state.layoutMode === 'pip_corner' ? visibleGameRect(state, sourceAspect) : null;
  if (!shown || (shown.w > 0.98 && shown.h > 0.98)) return null;
  return (
    <button type="button" className="mv" data-drag={dragging || undefined} aria-label="Move the picture. Drag it, or use the arrow keys. Press it to play."
      onPointerDown={(e) => { if (e.button) return; e.currentTarget.setPointerCapture(e.pointerId); grip.current = { x: e.clientX, y: e.clientY, from: shown, moved: false }; }}
      onPointerMove={(e) => {
        const g = grip.current;
        if (!g) return;
        const dx = e.clientX - g.x;
        const dy = e.clientY - g.y;
        if (!g.moved) { if (Math.hypot(dx, dy) < 5) return; g.moved = true; setDragging(true); onStart(); }
        const box = e.currentTarget.getBoundingClientRect();
        const x = g.from.x - (dx / box.width) * g.from.w;
        const y = g.from.y - (dy / box.height) * g.from.h;
        onMove((prev) => placeGame(prev, sourceAspect, x, y), true);
      }}
      onPointerUp={() => { const g = grip.current; grip.current = null; setDragging(false); if (g && !g.moved) onTap(); }}
      onPointerCancel={() => { grip.current = null; setDragging(false); }}
      onClick={(e) => { if (e.detail === 0) onTap(); }}
      onKeyDown={(e) => {
        const by = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!by) return;
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 0.1 : 0.02;
        onMove((prev) => { const r = visibleGameRect(prev, sourceAspect); return r ? placeGame(prev, sourceAspect, r.x + by[0] * step, r.y + by[1] * step) : prev; }, false);
      }}>
      {playing ? null : <span><SuIcon name="move" size={16} />Drag to move</span>}
    </button>
  );
}

export function Original({ ed, on, fitting, onDone, onLayouts }: { ed: Editor; on: boolean; fitting: boolean; onDone: () => void; onLayouts: () => void }) {
  const { state } = ed;
  const [frame, setFrame] = useState(0);
  const last = useRef(0);
  const from = useRef<{ cam: NormalizedRect; game: NormalizedRect } | null>(null);
  useRepaint(ed, () => {
    const now = performance.now();
    if (ed.isPlayingRef.current && now - last.current < 100) return;
    last.current = now;
    setFrame((n) => n + 1);
  }, on, [state.layoutMode, on]);
  if (state.layoutMode === 'blur_fit') {
    return (
      <figure className="orig" style={{ '--src': `${ed.sourceAspect || 16 / 9}` } as CSSProperties}>
        <div className="pic"><SourceView ed={ed} on={on} label="The original" /></div>
        <figcaption>The whole picture is kept. Pick another layout to choose what goes where.</figcaption>
      </figure>
    );
  }
  // The box shows what the video keeps, so what is inside it is what you get.
  const shapes = boxShapes(state, ed.sourceAspect);
  const rects = { cam: keptPart(state.camRect, shapes.cam), game: keptPart(state.gameRect, shapes.game) };
  const held = (role: 'cam' | 'game' | 'hud', rect: NormalizedRect) => (role === 'hud' ? rect : heldShape(from.current?.[role] ?? rects[role], rect, shapes[role]));
  return (
    <figure className="orig" style={{ '--src': `${ed.sourceAspect || 16 / 9}` } as CSSProperties}>
      <div className="pic boxes">
        <SourceCropStage
          videoEl={ed.videoEl} frameKey={frame} quietMount
          camRect={rects.cam} gameRect={rects.game} hudRect={ed.stacked ? state.hudRect : null}
          showCamBox={ed.stacked || state.layoutMode === 'pip_corner'} showCutAway
          names={BOX_NAMES} plain
          onBeginChange={() => { from.current = rects; ed.beginChange(); }}
          onChange={(role, rect, live) => { if (!live) from.current = null; ed.handleCropChange(role, held(role, rect), live); }}
          onPlaced={(role, rect) => {
            // After a drag the edit has the box already, and what is remembered has to be that very box.
            const { camRect, hudRect } = ed.stateRef.current;
            ed.handlePlaced(role, from.current && role !== 'game' ? (role === 'cam' ? camRect : hudRect ?? rect) : held(role, rect));
            from.current = null;
          }}
        />
      </div>
      {fitting ? (
        <div className="hint" role="status">
          <span>{!ed.missingBoxes.length ? 'Drag it again, or pull a corner, until it fits.' : <>Drag the {ed.missingBoxes.length > 1 ? 'boxes' : 'box'} over your {boxWords(ed.missingBoxes).replace(/ box(es)?$/, '')}.</>}</span>
          <button type="button" className="pri" onClick={() => { ed.setWall((w) => confirmBoxes(w, ed.stateRef.current)); onDone(); }}>Done</button>
          <button type="button" className="su-tb" onClick={onLayouts}>Use another layout</button>
        </div>
      ) : (
        <figcaption>What’s inside a box is what shows. Drag it to move it, or a corner to zoom.</figcaption>
      )}
    </figure>
  );
}
