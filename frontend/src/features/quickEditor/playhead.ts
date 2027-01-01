import { useSyncExternalStore } from 'react';

/**
 * The playhead lives outside React state: playback writes it every frame, and
 * only the few views that draw it subscribe (the needle and slider value are
 * updated in place, the timecode re-renders at most ten times a second). The
 * inspector reads it on demand, so 60 fps playback never re-renders it.
 */
export type PlayheadStore = {
  get: () => number;
  set: (t: number) => void;
  subscribe: (listener: (t: number) => void) => () => void;
};

export function createPlayheadStore(initial = 0): PlayheadStore {
  let time = initial;
  const listeners = new Set<(t: number) => void>();
  return {
    get: () => time,
    set: (t) => {
      if (t === time) return;
      time = t;
      for (const listener of listeners) listener(t);
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** The playhead rounded down to `step` seconds; re-renders only when that value changes. */
export function usePlayheadTime(store: PlayheadStore, step = 0.1): number {
  return useSyncExternalStore(
    store.subscribe,
    () => Math.floor(store.get() / step + 1e-6) * step,
  );
}
