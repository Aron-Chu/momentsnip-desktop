// Motion drawn from script, on the same scale and curve as the CSS: the steps
// live in styles/tokens.css, and the visitor's reduced-motion choice stops it.

/** The computer's own setting, or Less motion in Tiltup's settings. */
export function prefersReducedMotion(): boolean {
  if (typeof document !== 'undefined' && document.documentElement?.dataset?.motion === 'less') return true;
  return typeof window !== 'undefined' && (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false);
}

/** A CSS time in ms. The built styles shorten 280ms to .28s, so the unit counts. */
export function cssMs(value: string): number {
  const time = Number.parseFloat(value);
  return /[\d.]\s*s\s*$/i.test(value) ? time * 1000 : time;
}

/** A step of the motion scale in ms, read from tokens.css, e.g. motionMs('--rf-motion-slow', 220). */
export function motionMs(token: string, fallback: number): number {
  if (typeof document === 'undefined') return fallback;
  const ms = cssMs(getComputedStyle(document.documentElement).getPropertyValue(token));
  return Number.isFinite(ms) && ms > 0 ? ms : fallback;
}

/** --rf-ease, cubic-bezier(0.16, 1, 0.3, 1): progress at share t of the time. */
export function settle(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  // x(s) climbs from 0 to 1, so halve towards the s whose x is t; y(s) is then 1 - (1 - s)^3.
  let lo = 0;
  let hi = 1;
  for (let i = 0; i < 24; i++) {
    const s = (lo + hi) / 2;
    const x = 3 * (1 - s) * (1 - s) * s * 0.16 + 3 * (1 - s) * s * s * 0.3 + s * s * s;
    if (x < t) lo = s;
    else hi = s;
  }
  const s = (lo + hi) / 2;
  return 1 - (1 - s) ** 3;
}

/** Calls onFrame with eased progress 0 to 1 over ms, then onDone. Returns a stop that skips onDone. */
export function tween(ms: number, onFrame: (k: number) => void, onDone: () => void): () => void {
  let frame = 0;
  let start: number | null = null;
  const step = (now: number) => {
    start ??= now;
    const t = Math.min(1, (now - start) / ms);
    onFrame(settle(t));
    if (t < 1) frame = requestAnimationFrame(step);
    else onDone();
  };
  frame = requestAnimationFrame(step);
  return () => cancelAnimationFrame(frame);
}
