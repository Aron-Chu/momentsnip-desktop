import { useEffect } from 'react';
import type { RefObject } from 'react';

/** Which ends of a scrolling box hide more: '', 'start', 'end' or 'both'. */
export function fadeEnds(pos: number, room: number): '' | 'start' | 'end' | 'both' {
  const start = pos > 1;
  const end = pos < room - 1;
  return start && end ? 'both' : start ? 'start' : end ? 'end' : '';
}

/**
 * Marks a scrolling box with data-fade for the CSS edge fade, so a cut-off row
 * reads as "more this way". Follows scrolling, resizes and swapped contents.
 * `mounted` names when the box comes and goes, so the marking starts again.
 */
export function useScrollFade(ref: RefObject<HTMLElement | null>, axis: 'x' | 'y', mounted: unknown = true): void {
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const mark = () => {
      const fade =
        axis === 'x'
          ? fadeEnds(el.scrollLeft, el.scrollWidth - el.clientWidth)
          : fadeEnds(el.scrollTop, el.scrollHeight - el.clientHeight);
      if (fade) el.dataset.fade = fade;
      else delete el.dataset.fade;
    };
    const sizes = new ResizeObserver(mark);
    const watchChildren = () => {
      sizes.disconnect();
      sizes.observe(el);
      for (const child of Array.from(el.children)) sizes.observe(child);
      mark();
    };
    const swaps = new MutationObserver(watchChildren);
    swaps.observe(el, { childList: true });
    watchChildren();
    el.addEventListener('scroll', mark, { passive: true });
    return () => {
      el.removeEventListener('scroll', mark);
      swaps.disconnect();
      sizes.disconnect();
      delete el.dataset.fade;
    };
  }, [ref, axis, mounted]);
}
