import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { bringBackEdits, editStore, keepEdits, storedEdits } from '../features/quickEditor/editStore';
import { HERE, inDesktop, TAB, WHO } from '../features/quickEditor/here';
import { downloadBlob } from '../pages/QuickEditor';
import { accountsBuilt, siteName, useAccount } from './account';
import { Browsers } from './AccountSheet';
import { packCopy, readCopy } from './copy';
import { SuIcon, type IconName } from './icons';
import { bringBackDrafts, loadDrafts } from './postDrafts';
import { disconnect, postingBuilt, PostingError, readAccounts, readSites, type Account, type PostSite } from './posting';
import { protectionWords, useProtection } from './protection';
import type { ClipRow, Example } from './rows';
import { canKeepHandles, readShelf } from './shelf';
import { SiteMark } from './SiteMark';

/** Where the speech model is kept once someone has said yes to it. */
const MODEL = 'transformers-cache';
const KEPT = { 30: 'Kept for 30 days after your last change.', 365: 'Kept for a year after your last change.', always: 'Kept until you delete them.' } as const;
const many = (n: number, one: string, more: string) => `${n} ${n === 1 ? one : more}`;
const size = (bytes: number) => (bytes < 1e6 ? 'Less than 1 MB' : bytes < 1e9 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);

type Room = { edits: number; pictures: number; model: number; rest: number };

async function modelBytes(): Promise<number> {
  try {
    if (!(await caches.has(MODEL))) return 0;
    const kept = await caches.open(MODEL);
    const all = await Promise.all((await kept.keys()).map(async (key) => (await (await kept.match(key))?.blob())?.size ?? 0));
    return all.reduce((sum, n) => sum + n, 0);
  } catch { return 0; }
}

/** What each thing takes up, counted from the things themselves. */
async function measure(): Promise<Room> {
  const [edits, shelf, model] = await Promise.all([storedEdits().catch(() => null), readShelf(), modelBytes()]);
  let rest = 0;
  try { for (const key of Object.keys(localStorage)) rest += 2 * (key.length + (localStorage.getItem(key)?.length ?? 0)); } catch { /* Blocked storage holds nothing. */ }
  return {
    edits: new Blob([JSON.stringify(edits ?? [])]).size,
    pictures: [...shelf.values()].reduce((sum, row) => sum + (row.wide?.size ?? 0) + (row.tall?.size ?? 0), 0),
    model, rest,
  };
}

function Panel({ id, icon, title, note, children }: { id: string; icon: IconName; title: string; note: string; children: ReactNode }) {
  return (
    <section className="th-in" data-th={id} aria-labelledby={`th-${id}`}>
      <header><SuIcon name={icon} size={20} /><div><h2 id={`th-${id}`} tabIndex={-1}>{title}</h2><p>{note}</p></div></header>
      {children}
    </section>
  );
}

/** The sites Tiltup may post to. Only there where posting from Tiltup is switched on. */
function Sites({ onPost }: { onPost: () => void }) {
  const { me } = useAccount();
  const [all, setAll] = useState<{ sites: PostSite[]; accounts: Account[]; /** Signed out, so the server won't say what is connected. */ out?: boolean } | null>(null);
  const [asking, setAsking] = useState('');
  const [busy, setBusy] = useState(false);
  const [said, setSaid] = useState<{ text: string; bad?: boolean }>({ text: '' });
  const list = useRef<HTMLUListElement>(null);
  const read = useCallback(async () => {
    try {
      const { enabled, items } = await readSites();
      setAll({ sites: enabled ? items : [], accounts: enabled ? await readAccounts() : [] });
    } catch (e) {
      const out = e instanceof PostingError && e.status === 401;
      setAll({ sites: [], accounts: [], out });
      if (!out) setSaid({ text: 'Couldn’t check which sites are connected. Try again in a moment.', bad: true });
    }
  }, []);
  useEffect(() => { setSaid({ text: '' }); setAsking(''); void read(); }, [read, me?.name]);
  const focus = (what: string) => requestAnimationFrame(() => (list.current?.querySelector<HTMLElement>(what) ?? list.current)?.focus());
  async function leave(account: Account, site: string) {
    setBusy(true);
    try {
      const { revoked_at_site, canceled_posts } = await disconnect(account.id);
      setSaid({ text: `${site} is disconnected.${canceled_posts ? ` ${many(canceled_posts, 'waiting post was', 'waiting posts were')} canceled.` : ''}${revoked_at_site ? '' : ` Tiltup deleted its access, but ${site} didn’t confirm it. Remove Tiltup in your ${site} settings too.`}` });
      setAsking('');
      await read();
      focus('button');
    } catch (e) {
      setSaid({ text: e instanceof PostingError ? e.message : `Couldn’t disconnect ${site}. It’s still connected. Try again in a moment.`, bad: true });
    } finally { setBusy(false); }
  }
  if (!all) return <p role="status">Checking…</p>;
  return (
    <>
      {all.accounts.length ? (
        <ul ref={list} tabIndex={-1} className="sites">
          {all.accounts.map((a) => {
            const site = all.sites.find((s) => s.id === a.site)?.name ?? a.site;
            return (
              <li key={a.id}>
                <span className="acct-way"><SiteMark id={a.site} size={20} /><span><b>{site}</b><small>{a.name}{a.status === 'connected' ? '' : '. Needs connecting again'}</small></span></span>
                {asking === a.id ? null : <button type="button" className="su-tb" data-leave={a.id} aria-label={`Disconnect ${site}, ${a.name}`} onClick={() => { setSaid({ text: '' }); setAsking(a.id); focus('[data-keep]'); }}>Disconnect</button>}
                {asking === a.id ? (
                  <div className="ask" role="group" aria-label={`Disconnect ${site}?`}><p>Tiltup won’t be able to post to {a.name} on {site}, and posts still waiting are canceled. Posts already there stay.</p>
                    <div className="row"><button type="button" className="sec sm" disabled={busy} onClick={() => void leave(a, site)}>Disconnect</button><button type="button" className="su-tb" data-keep disabled={busy} onClick={() => { setAsking(''); focus(`[data-leave="${CSS.escape(a.id)}"]`); }}>Keep it</button></div>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : said.bad ? null : <p>{all.out ? 'Sign in to see the sites you’ve connected.' : 'Tiltup isn’t connected to any site.'}</p>}
      <p role={said.bad ? 'alert' : 'status'} className={said.bad ? 'bad' : undefined}>{said.text}</p>
      <div className="row th-end"><button type="button" className="sec" onClick={onPost}>{all.accounts.length ? 'Connect or renew' : 'Connect a site'}</button></div>
    </>
  );
}

/** Everything Tiltup keeps, by where it is, with what can be done about each. */
export default function Things({ rows, examples = [], clip, onClips, onSettings, onPost, onAccount, refresh, setNote }: {
  /** null when this browser won't show its saved edits. */
  rows: ClipRow[] | null; examples?: readonly Example[]; onClips: (missing: boolean) => void; onSettings: () => void; onPost: () => void; onAccount: () => void;
  /** A clip is open, so there is a post to go to. */
  clip: boolean;
  refresh: () => Promise<void>; setNote: (text: string) => void;
}) {
  const { me, providers } = useAccount();
  const [protection, protect] = useProtection();
  const [asked, setAsked] = useState(false);
  const waits = protection === 'protected' || protection === 'checking' || protection === 'asking';
  const [room, setRoom] = useState<Room | null>(null);
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const model = useRef<HTMLLIElement>(null);
  const clips = rows ?? [];
  // Tiltup's own examples aren't the person's videos.
  const videos = clips.filter((r) => !examples.some((e) => e.id === r.sourceId)).length;
  const lost = clips.filter((r) => !r.found).length;
  const count = () => measure().then(setRoom).catch(() => {});
  useEffect(() => { void count(); }, [rows]);
  useEffect(() => { void refresh(); }, [refresh]);

  const focusModel = (what: string) => requestAnimationFrame(() => (model.current?.querySelector<HTMLElement>(what) ?? model.current)?.focus());
  async function clearModel() {
    setBusy(true);
    const gone = await caches.delete(MODEL).catch(() => false);
    const now = await measure().catch(() => null);
    // On screen before the focus moves, or it can land on a button that is about to go.
    flushSync(() => {
      if (now) setRoom(now);
      setBusy(false);
      setAsking(false);
      setNote(gone ? 'The speech model is deleted. Your captions are still here.' : 'Couldn’t delete the speech model. It’s still here. Try again.');
    });
    (model.current?.querySelector<HTMLElement>('button') ?? model.current)?.focus();
  }
  async function saveCopy() {
    setNote('');
    const edits = await storedEdits().catch(() => null);
    if (!edits) { setNote(`${WHO} couldn’t read your edits, so no copy was made. Try again.`); return; }
    const now = new Date();
    downloadBlob(new Blob([packCopy(edits, loadDrafts(), now)], { type: 'application/json' }), `Tiltup edits ${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}.json`);
    setNote(`Saving a copy of ${many(edits.length, 'edit', 'edits')} to your downloads. Keep your videos too, because they aren’t in it.`);
  }
  async function bringBack(file: File) {
    setNote('');
    setProblem('');
    setBusy(true);
    try {
      const copy = readCopy(await file.text(), Date.now());
      if (!copy) { setProblem(`“${file.name}” isn’t a copy of Tiltup edits. Nothing changed.`); return; }
      await editStore.dropExpired(Date.now());
      const added = await bringBackEdits(copy.edits);
      if (!added) { setProblem(`Couldn’t put the edits back, so nothing changed. Check that this computer has free space, close other Tiltup ${TAB}s and try again.`); return; }
      const words = bringBackDrafts(Object.fromEntries(added.flatMap((key) => (copy.posts[key] ? [[key, copy.posts[key]]] : []))));
      const same = copy.edits.length - added.length;
      await refresh();
      setNote([
        added.length ? `Brought back ${many(added.length, 'edit', 'edits')}.` : 'There was nothing new to bring back.',
        same ? `${many(same, 'was already here and stays as it is', 'were already here and stay as they are')}.` : '',
        copy.bad ? `${many(copy.bad, 'couldn’t be read by this version of Tiltup and was left out', 'couldn’t be read by this version of Tiltup and were left out')}.` : '',
        words ? '' : 'There was no room for some of the post text.',
      ].filter(Boolean).join(' '));
    } catch { setProblem(`Couldn’t read “${file.name}”. Nothing changed.`); } finally { setBusy(false); }
  }

  const parts = room ? ([['edits', room.edits], ['pictures', room.pictures], ['model', room.model], ['rest', room.rest]] as const).filter(([id, n]) => n > 0 && (id !== 'edits' || clips.length)) : [];
  const total = parts.reduce((sum, [, n]) => sum + n, 0);
  const accounts = accountsBuilt && providers.length > 0;
  const from = me ? siteName((me.ways.find((w) => w.current) ?? me.ways[0])?.provider ?? null) : '';
  return (
    <div className="place things">
      <div className="th-top"><h1>Where your things are</h1>
        <p className="lead">Your videos and edits stay on this computer. {postingBuilt ? 'A video only goes online when you post it.' : 'Tiltup doesn’t put them online.'}</p></div>
      <div className="th-all">
        <Panel id="here" icon="folder" title="This computer" note={inDesktop ? 'Anyone who uses your Windows account can open these.' : 'Anyone who uses this browser on this computer can open these.'}>
          <h3>Your videos</h3>
          <ul className="th-rows">
            <li><span><b>{videos ? many(videos, 'video', 'videos') : 'No videos yet'}</b><small>{videos === 1 ? 'It stays in your own folder. Tiltup never copies or changes it.' : 'They stay in your own folders. Tiltup never copies or changes them.'}</small></span></li>
            {lost ? (
              <li><span><b className="th-lost"><SuIcon name="warn" size={17} />{canKeepHandles() ? `${lost} can’t be found` : `${many(lost, 'needs choosing again', 'need choosing again')}`}</b>
                <small>{canKeepHandles() ? 'Moved, renamed or deleted. Your edit is safe either way.' : `${WHO} forgets where a video is when you close ${inDesktop ? 'it' : 'the page'}. Your edits are safe.`}</small></span>
                <button type="button" className="sec sm" onClick={() => onClips(true)}>{lost === 1 ? 'Find it' : 'Find them'}</button></li>
            ) : null}
          </ul>
          <h3>{inDesktop ? 'What Tiltup keeps' : 'In this browser'}</h3>
          {total >= 1_000_000 ? (
            <>
              <p className="th-size"><b>{size(total)}</b> in all</p>
              <div className="th-bar" aria-hidden="true">{parts.map(([id, n]) => <i key={id} data-part={id} style={{ flexGrow: n }} />)}</div>
            </>
          ) : null}
          <ul className="th-rows">
            <li><i data-part="edits" /><span><b>{rows === null ? 'Your edits' : clips.length ? many(clips.length, 'edit', 'edits') : 'No edits yet'}</b>
              <small>{rows === null ? `${WHO} won’t show them right now.` : <>{room && clips.length ? `${size(room.edits)}. ` : ''}{KEPT[keepEdits()]}</>}</small></span>
              <span className="row"><button type="button" className="su-tb" aria-label="Change how long edits are kept" onClick={onSettings}>Change</button>{clips.length ? <button type="button" className="sec sm" onClick={() => onClips(false)}>See them</button> : null}</span></li>
            {inDesktop || !clips.length ? null : (
              <li><i data-part="edits" /><span><b>If this computer runs low on space</b><small role={asked ? 'status' : undefined}>{protectionWords(protection)}</small></span>
                {protection === 'unsupported' ? null : <button type="button" className="sec sm" aria-disabled={waits || undefined} onClick={() => { setAsked(true); void protect(); }}>{protection === 'protected' ? <><SuIcon name="tick" size={16} />Protected</> : protection === 'asking' ? 'Asking…' : protection === 'denied' ? 'Ask again' : 'Protect edits'}</button>}</li>
            )}
            <li><i data-part="pictures" /><span><b>Pictures of your clips</b><small>{room ? `${size(room.pictures)}. ` : ''}Each goes when its edit does.</small></span></li>
            <li ref={model} tabIndex={-1}><i data-part="model" /><span><b>Speech model, for captions</b><small>{room?.model ? size(room.model) : 'Not downloaded. Tiltup asks first when you want captions made.'}</small></span>
              {room?.model && !asking ? <button type="button" className="sec sm" aria-label="Delete the speech model" onClick={() => { setNote(''); setAsking(true); focusModel('[data-keep]'); }}>Delete</button> : null}
              {asking ? (
                <div className="ask" role="group" aria-label="Delete the speech model?"><p>Delete the speech model? Captions you’ve made stay. To make more, Tiltup has to download it again ({size(room?.model ?? 0)}).</p>
                  <div className="row"><button type="button" className="sec sm" disabled={busy} onClick={() => void clearModel()}>Delete it</button><button type="button" className="su-tb" data-keep disabled={busy} onClick={() => { setAsking(false); focusModel('button'); }}>Keep it</button></div></div>
              ) : null}</li>
            <li><i data-part="rest" /><span><b>Post text, settings and saved looks</b><small>{room ? size(room.rest) : ''}</small></span></li>
          </ul>
          <div className="th-copy">
            <div className="row"><button type="button" className="sec" disabled={!clips.length} onClick={() => void saveCopy()}><SuIcon name="down" size={17} />Save a copy of your edits</button>
              <button type="button" className="sec" disabled={busy || rows === null} onClick={() => input.current?.click()}>Bring back a copy</button></div>
            <p>One file with your edits and post text, for another computer or just in case. Your videos aren’t in it. Bringing it back never replaces an edit that’s {HERE}.</p>
            {problem ? <p role="alert" className="bad">{problem}</p> : null}
            <input ref={input} type="file" accept=".json,application/json" hidden aria-label="Choose a copy of your edits" onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (file) void bringBack(file); }} />
          </div>
        </Panel>

        <Panel id="server" icon="user" title="Tiltup’s server" note={me ? 'Only what signing in needs' : 'Nothing of yours'}>
          {me ? (
            <>
              <ul className="sites"><li><span><b>{me.name}</b><small>Your name and account number, from {from}</small></span></li></ul>
              {postingBuilt ? <p>A video you post is here until it’s sent, then deleted, usually within a day.</p> : null}
              <Browsers onOut={() => { setNote('You’re signed out. Your edits are still here.'); requestAnimationFrame(() => document.getElementById('th-server')?.focus()); }} setProblem={setNote} />
              <div className="row th-end"><button type="button" className="sec" onClick={onAccount}>Manage or delete your account</button></div>
            </>
          ) : (
            <>
              <p>{postingBuilt ? 'No edits and no name. A video you post is here until it’s sent, then deleted, usually within a day.' : 'No videos, no edits and no name.'} {accounts ? 'You don’t need an account to edit, and signing in would only add your name and account number.' : 'You don’t need an account to edit.'}</p>
              {accounts ? <div className="row th-end"><button type="button" className="sec" onClick={onAccount}>Sign in</button></div> : null}
            </>
          )}
        </Panel>

        <Panel id="sites" icon="send" title="Other sites" note={postingBuilt ? 'Where you let Tiltup post' : 'Nothing connected'}>
          {postingBuilt ? <Sites onPost={onPost} /> : (
            <>
              <p>Tiltup can’t reach your channels. You upload the finished video yourself, and Finish has the title and text ready to paste.</p>
              <div className="row th-end"><button type="button" className="sec" onClick={onPost}>{clip ? 'Go to Finish' : 'Go to your clips'}</button></div>
            </>
          )}
        </Panel>
      </div>
    </div>
  );
}
