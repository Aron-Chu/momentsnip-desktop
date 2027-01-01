// Safari only lets sound start from inside a tap or a key press, and forgets the tap by the time a clip's sound is
// ready. So everything is heard through one speaker, and any tap opens it for the rest of the visit.

let context: AudioContext | null = null;
/** Whether a tap has opened it. After that it can start at any time. */
let opened = false;
/** Whether something has asked to be heard. Until then an opened speaker is put to sleep again. */
let wanted = false;

function speaker(): AudioContext {
  if (!context) {
    context = new AudioContext();
    // An iPhone switched to silent would otherwise mute the clip.
    const session = (navigator as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'playback';
  }
  return context;
}

/** Waits until the speaker is allowed to play, which in Safari can be the next tap. What to play is best worked out after that. */
export async function openSpeaker(): Promise<AudioContext> {
  wanted = true;
  const ctx = speaker();
  if (ctx.state !== 'running') await ctx.resume();
  return ctx;
}

/** Leaving the editor: nothing is heard and the sound hardware is let go. */
export function restSpeaker() {
  wanted = false;
  if (context?.state === 'running') void context.suspend().catch(() => {});
}

function onTap() {
  if (context?.state === 'running' || (opened && !wanted)) return;
  const ctx = speaker();
  void ctx.resume().then(() => { opened = true; if (!wanted) return ctx.suspend(); }).catch(() => { /* The next tap tries again. */ });
}

if (typeof window !== 'undefined' && typeof AudioContext !== 'undefined') {
  for (const name of ['touchend', 'mousedown', 'keydown', 'click'] as const) window.addEventListener(name, onTap, { capture: true, passive: true });
}
