/**
 * One-letter shortcuts can fire by accident with speech control or a slipped key, so each
 * person can turn them off (WCAG 2.1.4). Space, Undo and Redo always work.
 */
const KEY = 'tiltup.single-keys.v1';

export function singleKeysOn(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

/** Marks the page, so the key hints on buttons go when the keys do nothing. */
export function showKeyHints(): void {
  document.documentElement.toggleAttribute('data-keys-off', !singleKeysOn());
}

/** False when this browser refuses to remember the choice; nothing changes then. */
export function setSingleKeys(on: boolean): boolean {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch {
    return false;
  }
  showKeyHints();
  return true;
}
