import { flushSync } from 'react-dom';
import { prefersReducedMotion } from './motion';

type ViewTransitionDocument = Document & {
  startViewTransition?: (update: () => void) => { ready?: Promise<unknown> } | undefined;
};

/**
 * Runs a React state change inside a view transition where the browser has
 * one and the visitor allows motion; otherwise it just runs the change.
 */
export function withViewTransition(update: () => void): void {
  const doc = document as ViewTransitionDocument;
  const reduce = prefersReducedMotion();
  // On a single-column desk the scrollbar can appear during the swap.
  // A viewport-wide transition snapshot would briefly introduce side scroll.
  const narrow = window.matchMedia?.('(max-width: 960px)').matches ?? false;
  if (!doc.startViewTransition || reduce || narrow) {
    update();
    return;
  }
  const transition = doc.startViewTransition(() => flushSync(update));
  // A skipped transition (another began, or the page was hidden or resized) rejects `ready`.
  // The change itself still runs, so only the animation is lost: nothing to report.
  transition?.ready?.catch(() => {});
}
