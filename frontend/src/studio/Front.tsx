import { createContext, useContext, useEffect, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react';
import { inDesktop } from '../features/quickEditor/here';
import { prefersReducedMotion } from '../features/quickEditor/motion';
import { SuIcon } from './icons';
import type { Example } from './rows';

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

/** Files are being dragged over the window. */
export const Dropping = createContext(false);

export const exampleShot = (e: Example): Shot => ({ id: e.id, name: e.name, wide: e.still, film: e.film, focus: e.focus });
/** Whose footage it is, wherever it is on show. */
export const Credit = ({ of }: { of: readonly Example[] }) => (of.length ? (
  <p className="credit">{of.map((e) => `${e.name} by ${e.by}`).join('; ')}. <a className="link" href={inDesktop ? of[0].source : './MEDIA-NOTICE.txt'} target="_blank" rel="noopener noreferrer">{inDesktop ? 'See the source' : 'Credits'}</a></p>
) : null);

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
  const dropping = useContext(Dropping);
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
