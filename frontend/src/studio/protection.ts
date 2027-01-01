import { useCallback, useEffect, useState } from 'react';

export type Protection = 'checking' | 'available' | 'asking' | 'protected' | 'denied' | 'unsupported';
/** What this browser does with edits when space runs low. */
export const protectionWords = (status: Protection): string => (status === 'protected' ? 'This browser won’t delete them to free up space. Clearing site data still does.'
  : status === 'checking' ? 'Checking this browser…'
    : status === 'asking' ? 'If the browser asks, choose Allow.'
      : status === 'denied' ? 'This browser said no, so it may still delete them when space runs low. You can ask again later.'
        : 'This browser may delete them when space runs low. Videos you’ve downloaded aren’t affected.');
const GRANTED = 'tiltup:edits-protected';

/**
 * Whether this browser may delete saved edits to free up space. Browser persistence is separate from the
 * time Tiltup keeps edits, and only a click asks for it.
 */
export function useProtection(): [Protection, () => Promise<void>] {
  const [status, setStatus] = useState<Protection>('checking');
  useEffect(() => {
    let active = true;
    const granted = () => setStatus('protected');
    window.addEventListener(GRANTED, granted);
    void (async () => {
      try {
        const storage = navigator.storage;
        const already = await storage?.persisted?.();
        if (active) setStatus(already ? 'protected' : typeof storage?.persist === 'function' ? 'available' : 'unsupported');
      } catch { if (active) setStatus('unsupported'); }
    })();
    return () => { active = false; window.removeEventListener(GRANTED, granted); };
  }, []);
  const protect = useCallback(async () => {
    if (status !== 'available' && status !== 'denied') return;
    setStatus('asking');
    const granted = await navigator.storage.persist().catch(() => false);
    setStatus(granted ? 'protected' : 'denied');
    if (granted) window.dispatchEvent(new Event(GRANTED));
  }, [status]);
  return [status, protect];
}
