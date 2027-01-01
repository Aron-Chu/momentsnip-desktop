const onApple = typeof navigator !== 'undefined' && /^(Mac|iP)/.test(navigator.platform);

/** A shortcut as this keyboard's own keys name it. */
export const keysFor = (apple: boolean) => (apple
  ? { undo: '⌘ Z', redo: '⇧ ⌘ Z', search: '⌘ K', paste: '⌘ V' }
  : { undo: 'Ctrl Z', redo: 'Ctrl Y', search: 'Ctrl K', paste: 'Ctrl V' });
export const SHORTCUTS = keysFor(onApple);
