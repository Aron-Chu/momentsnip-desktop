import { useEffect, useState, useSyncExternalStore } from 'react';
import { finishedAct, landing, type Act, type Landed } from './desktop';

/** Where the last video went in Momentsnip Desktop. Always null in a browser, which never says. */
export const useLanded = (): Landed | null => useSyncExternalStore(landing.watch, landing.now);

/** A heading and a sentence, saying no more than Windows has confirmed. */
export function landedWords({ state, kept }: Landed): [string, string] {
  if (state === 'saving') return ['Your video is made', 'Saving it to your downloads…'];
  if (state === 'lost') return ['The video wasn’t saved', 'Windows didn’t keep it in your downloads. Check that there is free space, then save it again.'];
  return ['Your video is saved', kept === null ? 'It’s in your downloads.'
    : kept ? 'It’s in your downloads and in your Momentsnip library.' : 'It’s in your downloads. It couldn’t be added to your Momentsnip library.'];
}

const WAYS: ReadonlyArray<[Act, string, string]> = [['show', 'Show in folder', ''], ['open', 'Open', ''], ['copy', 'Copy', 'Copied. Paste it into a chat, an email or a folder.']];

/** What to do with the file itself, by the number Desktop gave it. */
export function LandedActions({ id }: { id: number }) {
  const [said, setSaid] = useState({ text: '', bad: false });
  useEffect(() => setSaid({ text: '', bad: false }), [id]);
  const run = (act: Act, done: string) => {
    setSaid({ text: '', bad: false });
    finishedAct(id, act).then(() => setSaid({ text: done, bad: false }), (why) => setSaid({ text: String(why), bad: true }));
  };
  return (
    <>
      <div className="fin-file-do" role="group" aria-label="The video file">
        {WAYS.map(([act, name, done]) => <button key={act} type="button" className="sec" onClick={() => run(act, done)}>{name}</button>)}
      </div>
      <p className={said.bad ? 'fin-said bad' : 'fin-said'} role="status">{said.text}</p>
    </>
  );
}
