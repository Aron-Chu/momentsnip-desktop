import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { prefersReducedMotion } from '../features/quickEditor/motion';
import { SuIcon } from './icons';

/** One clip the front can show: wide behind everything, and tall in the row. */
export type Shot = {
  id: string; name: string;
  wide: string | null; tall?: string | null;
  /** What is open now is drawn, not stored. */
  view?: { wide: ReactNode; tall: ReactNode };
  film?: string;
  /** Where the subject is, 0 to 1 across, for the tall crop. */
  focus?: number;
};

/** What the places without a clip need from around them. */
export const Shelf = createContext<{ still?: string; dropping: boolean; rows: ReadonlyArray<{ key: string; name: string; wide: string | null; tall: string | null }>; open: (key: string) => void }>({ dropping: false, rows: [], open: () => {} });

const bare = (name: string) => name.replace(/\.[^.]+$/, '');

/** The film over its own still. The tall tile gets the same moment, so the two always match. */
function Film({ shot, on, play, tall, onEnd }: { shot: Shot; on: boolean; play: boolean; tall: RefObject<HTMLCanvasElement | null>; onEnd: () => boolean }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (on && play) void ref.current?.play().catch(() => { /* The still stays up. */ });
    else ref.current?.pause();
  }, [on, play]);
  useEffect(() => {
    const video = ref.current;
    if (!on || !video?.requestVideoFrameCallback) return;
    let id = 0;
    const draw = () => {
      const canvas = tall.current;
      const [w, h] = [video.videoWidth, video.videoHeight];
      const part = (h * 9) / 16;
      if (canvas) canvas.getContext('2d')?.drawImage(video, (w - part) * (shot.focus ?? 0.5), 0, part, h, 0, 0, canvas.width, canvas.height);
      id = video.requestVideoFrameCallback(draw);
    };
    id = video.requestVideoFrameCallback(draw);
    return () => video.cancelVideoFrameCallback(id);
  }, [on, shot.focus, tall]);
  return (
    <video ref={ref} src={shot.film} muted playsInline preload="auto" data-seen={seen || undefined} onPlaying={() => setSeen(true)}
      onEnded={(e) => { if (onEnd()) void e.currentTarget.play().catch(() => {}); }} />
  );
}

/** Fills the window behind the header, the notices and the words. A new clip settles in over the last one. */
function Backdrop({ shots, at, films, play, tall, onEnd }: { shots: readonly Shot[]; at: string; films: boolean; play: boolean; tall: RefObject<HTMLCanvasElement | null>; onEnd: () => boolean }) {
  const [layers, setLayers] = useState([{ n: 0, id: at }]);
  useEffect(() => setLayers((was) => {
    const top = was[was.length - 1];
    if (top.id === at) return was;
    const next = { n: top.n + 1, id: at };
    return prefersReducedMotion() ? [next] : [...was, next];
  }), [at]);
  const top = layers[layers.length - 1];
  return (
    <div className="front-bg" aria-hidden="true">
      {layers.map((layer) => {
        const shot = shots.find((s) => s.id === layer.id);
        if (!shot) return null;
        return (
          <div key={layer.n} className="f-shot" data-in={layer.n > 0 || undefined} style={{ '--x': `${(shot.focus ?? 0.5) * 100}%` } as CSSProperties}
            onAnimationEnd={(e) => { if (e.target === e.currentTarget) setLayers((was) => was.filter((l) => l.n >= layer.n)); }}>
            {/* A small picture from an older edit is softened, so it reads as a setting and not as a bad one. */}
            {shot.view?.wide ?? (shot.wide ? <img src={shot.wide} alt="" onLoad={(e) => { e.currentTarget.toggleAttribute('data-small', e.currentTarget.naturalHeight < 480); }} /> : null)}
            {films && shot.film ? <Film shot={shot} on={layer === top} play={play} tall={tall} onEnd={onEnd} /> : null}
          </div>
        );
      })}
    </div>
  );
}

/**
 * Footage behind everything, one main button, and a row of clips to start from instead. Pointing at a
 * clip in the row, or tabbing to it, puts it behind the page; pressing it opens it.
 */
export default function Front({ label, named = false, title, children, shots, at, onAt, row, foot, busy = false, onOpen }: {
  label: string; /** The heading is a clip's own name, which can be long. */ named?: boolean; title: ReactNode; children: ReactNode;
  shots: readonly Shot[]; at: string;
  /** Points at another clip. `null` when the row is left. */
  onAt: (id: string | null) => void;
  /** The words over the row, and what a press on a clip is called. */
  row?: { title?: string; verb: string };
  foot?: ReactNode; busy?: boolean; onOpen: (id: string) => void;
}) {
  const { dropping } = useContext(Shelf);
  const tall = useRef<HTMLCanvasElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const wait = useRef(0);
  const held = useRef(false);
  const shown = useRef(1);
  // Someone who asked for less movement, or to save data, gets the stills.
  const [films] = useState(() => shots.some((s) => s.film) && !prefersReducedMotion() && !(navigator as { connection?: { saveData?: boolean } }).connection?.saveData);
  const [play, setPlay] = useState(true);
  useEffect(() => () => window.clearTimeout(wait.current), []);
  // On a phone the row is wider than the screen, so the clip that comes up is brought into it.
  useEffect(() => {
    const box = list.current;
    const tile = box?.querySelector<HTMLElement>('[data-on]')?.parentElement;
    if (!box || !tile || held.current || box.scrollWidth <= box.clientWidth) return;
    box.scrollTo({ left: tile.offsetLeft - (box.clientWidth - tile.offsetWidth) / 2, behavior: prefersReducedMotion() ? 'auto' : 'smooth' });
  }, [at]);

  const point = (id: string | null, after = 0) => {
    window.clearTimeout(wait.current);
    if (after) wait.current = window.setTimeout(() => onAt(id), after); else onAt(id);
  };
  /** Each film once round, then it rests. While someone is on the row, theirs keeps playing. */
  const next = () => {
    if (held.current || shots.length < 2) return true;
    const here = shots.findIndex((s) => s.id === at);
    if (shown.current >= shots.length) setPlay(false);
    else { shown.current += 1; onAt(shots[(here + 1) % shots.length].id); }
    return false;
  };
  const toggle = () => { if (!play) shown.current = 1; setPlay(!play); };

  return (
    <>
      <Backdrop shots={shots} at={at} films={films} play={play} tall={tall} onEnd={next} />
      <section className="front" aria-label={label} data-row={row ? '' : undefined} data-named={named || undefined}>
        <div className="f-copy">
          <h1>{dropping ? <>Let go to<br /> open it.</> : title}</h1>
          {children}
        </div>
        {row ? (
          <div className="f-row">
            {row.title ? <p>{row.title}</p> : null}
            <ul ref={list} onPointerEnter={() => { held.current = true; }} onPointerLeave={(e) => { held.current = e.currentTarget.contains(document.activeElement); if (!held.current) point(null); }}
              onFocus={() => { held.current = true; }} onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget)) { held.current = false; point(null); } }}>
              {shots.map((s) => (
                <li key={s.id}>
                  <button type="button" className="f-tile" data-on={s.id === at || undefined} aria-label={`${row.verb} ${s.name}`} aria-disabled={busy || undefined}
                    onClick={() => { if (!busy) onOpen(s.id); }} onFocus={() => point(s.id)}
                    onPointerEnter={(e) => { if (e.pointerType !== 'touch') point(s.id, 110); }} onPointerLeave={() => window.clearTimeout(wait.current)}>
                    {s.view?.tall ?? (s.tall ?? s.wide ? <img src={s.tall ?? s.wide ?? ''} alt="" style={{ objectPosition: `${(s.focus ?? 0.5) * 100}% 50%` }} /> : <SuIcon name="play" size={22} />)}
                    {films && s.film && s.id === at ? <canvas ref={tall} width={254} height={452} /> : null}
                    <span>{s.name}</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {foot || films ? (
          <div className="f-foot">
            {foot}
            {films ? <button type="button" className="su-ib" aria-label={play ? 'Pause the footage' : 'Play the footage'} title={play ? 'Pause the footage' : 'Play the footage'} onClick={toggle}><SuIcon name={play ? 'pause' : 'play'} size={17} /></button> : null}
          </div>
        ) : null}
      </section>
    </>
  );
}

/** The same front for a place that works on a clip and has none yet. */
export function NoClip({ title, onOpen, children }: { title: string; onOpen: () => void; children: ReactNode }) {
  const { still, rows, open } = useContext(Shelf);
  const [at, setAt] = useState<string | null>(null);
  const shots: Shot[] = rows.length ? rows.slice(0, 5).map((r) => ({ id: r.key, name: bare(r.name), wide: r.wide, tall: r.tall })) : [{ id: '', name: '', wide: still ?? null }];
  return (
    <Front label="Start" title={title} shots={shots} at={shots.find((s) => s.id === at)?.id ?? shots[0].id} onAt={setAt} onOpen={open}
      row={rows.length ? { title: 'Or carry on with one of these', verb: 'Open' } : undefined}>
      <p>{children}</p>
      <div className="row">
        <button type="button" className="pri" onClick={onOpen}><SuIcon name="plus" size={18} />Open a clip</button>
        {/* After a reload the clip is closed but the edit is still there. */}
        {rows.length ? <a className="sec" href="#clips"><SuIcon name="grid" size={17} />Go to your saved clips</a> : null}
      </div>
    </Front>
  );
}
