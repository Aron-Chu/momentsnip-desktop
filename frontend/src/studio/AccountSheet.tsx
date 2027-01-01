import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import {
  deleteAccount, finishSignUp, getAccountDeletion, getSessions, loginUrl, removeLogin, signOutOthers, type AccountDeletion, type LoginIdentity, type LoginProviderId,
} from '../api/login';
import {
  DELETE_STOPS, accountWords, addWay, clearNews, confirmMe, editorPath, endingWords, isFresh, readMe, signIn, signOut, siteName, tellEditor, tellNews, useAccount, worked, type Me, type Outcome,
} from './account';
import { SuIcon, TiltupMark } from './icons';
import { postingBuilt } from './posting';

/** Each site's own mark, in the colors and shape it asks for. */
function LoginMark({ id, size = 18 }: { id: LoginProviderId; size?: number }) {
  return id === 'google' ? (
    <svg viewBox="0 0 48 48" width={size} height={size} aria-hidden="true" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  ) : (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" focusable="false">
      <path fill="#9146FF" d="M11.571 4.714h1.715v5.143H11.57zm4.715 0H18v5.143h-1.714zM6 0L1.714 4.286v15.428h5.143V24l4.286-4.286h3.428L22.286 12V0zm14.571 11.143l-3.428 3.428h-3.429l-3 3v-3H6.857V1.714h13.714z" />
    </svg>
  );
}

/**
 * Runs one trip to a site in another tab, and says where it is up to. A browser that blocks the tab
 * gets the address back as a link.
 */
function useTrip() {
  const [away, setAway] = useState<{ site: string; blocked: string | null } | null>(null);
  const [problem, setProblem] = useState('');
  const { news } = useAccount();
  // It ended one way or another, and the news says how.
  useEffect(() => { if (news) setAway(null); }, [news]);
  const go = (id: LoginProviderId, leave: () => Promise<string | null>) => {
    clearNews();
    setProblem('');
    void leave().then((blocked) => setAway({ site: siteName(id), blocked })).catch((error) => {
      setAway(null);
      setProblem(accountWords(error));
      void readMe().catch(() => null); // The server may know better who this is, or how long ago they signed in.
    });
  };
  const says = (
    <div className="acct-trip">
      <p role="status">{!away ? '' : away.blocked ? 'Your browser blocked the new tab.' : `Finish in the ${away.site} tab, then come back here. Your edit stays open.`}</p>
      {away?.blocked ? <a className="link" href={away.blocked} target="_blank" rel="noopener noreferrer" onClick={() => setAway({ ...away, blocked: null })}>Open {away.site} in a new tab</a> : null}
      {problem ? <p role="alert" className="bad">{problem}</p> : null}
    </div>
  );
  return { go, says, stop: useCallback(() => { setAway(null); setProblem(''); }, []) };
}

/** The sites this server can sign people in with, side by side and the same size. */
export function SignInButtons() {
  const { providers } = useAccount();
  const { go, says } = useTrip();
  return (
    <>
      <div className="idps">
        {providers.map((p) => <button key={p.id} type="button" className="idp" onClick={() => go(p.id, () => signIn(p.id))}><LoginMark id={p.id} />Continue with {siteName(p.id)}</button>)}
      </div>
      {says}
    </>
  );
}

/** Asks for one more sign-in with a way in this account already has. */
export function ConfirmButtons({ me, why }: { me: Me; why: string }) {
  const { go, says } = useTrip();
  return (
    <div className="ask" role="group" aria-label="Confirm it’s you">
      <p>{why} Sign in again, so nobody else can do it on your computer.</p>
      <div className="idps">
        {me.ways.map((w) => <button key={w.id} type="button" className="idp" onClick={() => go(w.provider, () => confirmMe(w.id))}><LoginMark id={w.provider} />Continue with {siteName(w.provider)}</button>)}
      </div>
      {says}
    </div>
  );
}

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: new Date(at).getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });

/* ---------- Signed out ---------- */

function SignedOut({ left, onEdits }: { left: boolean; onEdits: () => void }) {
  const { providers } = useAccount();
  const has = (id: LoginProviderId) => providers.some((p) => p.id === id);
  return (
    <>
      {left ? (
        <div className="acct-left"><p>Your edits stay in this browser. On a shared computer, delete them too.</p>
          <button type="button" className="sec" onClick={onEdits}>See your edits</button></div>
      ) : (
        <p className="lead">You don’t need an account to edit. {postingBuilt ? 'Signing in lets you connect your own channels and post from here.' : 'An account is for posting to your own channels from Tiltup, which isn’t switched on here yet.'} Signing in uploads nothing.</p>
      )}
      <SignInButtons />
      <ul className="acct-share">
        {has('google') ? <li>Google gives Tiltup your account number and name. It also sends your picture, which Tiltup doesn’t keep.</li> : null}
        {has('twitch') ? <li>Twitch gives Tiltup your account number and username.</li> : null}
        <li>Tiltup never sees your password or your email, and can’t post for you just because you signed in.</li>
      </ul>
    </>
  );
}

/* ---------- Signed in ---------- */

type Asking = { what: 'add'; provider: LoginProviderId } | { what: 'remove'; way: LoginIdentity } | null;

function Ways({ me }: { me: Me }) {
  const { providers } = useAccount();
  const [asking, setAsking] = useState<Asking>(null);
  const [problem, setProblem] = useState('');
  const [busy, setBusy] = useState(false);
  const trip = useTrip();
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const fresh = isFresh(me);
  const missing = providers.filter((p) => !me.ways.some((w) => w.provider === p.id));
  // What was asked for is done, or the ways in changed under it.
  const count = me.ways.length;
  const { stop } = trip;
  useEffect(() => { setAsking(null); stop(); }, [count, stop]);
  useEffect(() => { if (asking) box.current?.focus(); }, [asking, fresh]);
  const close = () => { setAsking(null); setProblem(''); requestAnimationFrame(() => list.current?.querySelector<HTMLElement>('button')?.focus()); };
  const add = (provider: LoginProviderId) => {
    clearNews();
    setProblem('');
    if (isFresh(me)) { setAsking(null); trip.go(provider, () => addWay(provider)); } else setAsking({ what: 'add', provider });
  };
  const remove = async (way: LoginIdentity) => {
    setBusy(true);
    setProblem('');
    try {
      const { signed_out } = await removeLogin(way.id);
      await readMe();
      if (!signed_out) { tellNews(`${siteName(way.provider)} is removed.`); list.current?.focus(); }
    } catch (error) { setProblem(accountWords(error)); await readMe().catch(() => null); } finally { setBusy(false); }
  };
  const never = <button type="button" className="su-tb" onClick={close}>{asking?.what === 'add' ? 'Not now' : 'Keep it'}</button>;
  return (
    <section aria-labelledby="acct-ways">
      <h3 id="acct-ways">Ways to sign in</h3>
      <ul ref={list} tabIndex={-1} className="sites">
        {me.ways.map((w) => (
          <li key={w.id}>
            <span className="acct-way"><LoginMark id={w.provider} size={20} /><span><b>{siteName(w.provider)}</b><small>{w.name ? `${w.name}. ` : ''}{w.current ? 'You signed in here with it' : `Added ${day(w.added_at)}`}</small></span></span>
            {w.can_remove ? <button type="button" className="su-tb" aria-label={`Remove ${siteName(w.provider)}`} onClick={() => { clearNews(); setProblem(''); setAsking({ what: 'remove', way: w }); }}>Remove</button> : null}
          </li>
        ))}
        {missing.map((p) => (
          <li key={p.id}>
            <span className="acct-way"><LoginMark id={p.id} size={20} /><span><b>{siteName(p.id)}</b><small>Not added</small></span></span>
            <button type="button" className="sec sm" aria-label={`Add ${siteName(p.id)}`} onClick={() => add(p.id)}>Add</button>
          </li>
        ))}
      </ul>
      {asking ? (
        <div ref={box} tabIndex={-1} className="acct-ask">
          {!fresh ? <><ConfirmButtons me={me} why={asking.what === 'add' ? `Adding ${siteName(asking.provider)} gives another way into this account.` : `Removing ${siteName(asking.way.provider)} takes away a way in.`} />{never}</>
            : asking.what === 'add' ? (
              <div className="ask"><p>Thanks. Now add {siteName(asking.provider)}.</p>
                <div className="row"><button type="button" className="sec" onClick={() => add(asking.provider)}>Add {siteName(asking.provider)}</button>{never}</div></div>
            ) : (
              <div className="ask"><p>Remove {siteName(asking.way.provider)}{asking.way.name ? ` (${asking.way.name})` : ''}? {asking.way.current ? 'You’re signed out here, and everywhere you used it.' : 'Browsers signed in with it are signed out.'} You can still sign in with {siteName(me.ways.find((w) => w.id !== asking.way.id)?.provider ?? null)}.</p>
                <div className="row"><button type="button" className="sec" disabled={busy} onClick={() => void remove(asking.way)}>Remove {siteName(asking.way.provider)}</button>{never}</div></div>
            )}
        </div>
      ) : null}
      {trip.says}
      {problem ? <p role="alert" className="bad">{problem}</p> : null}
    </section>
  );
}

export function Browsers({ onOut, setProblem }: { onOut: () => void; setProblem: (text: string) => void }) {
  const [others, setOthers] = useState<{ count: number; last: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const here = useRef<HTMLButtonElement>(null);
  const read = useCallback(() => getSessions().then(({ items }) => {
    const rest = items.filter((s) => !s.is_current);
    setOthers({ count: rest.length, last: Math.max(0, ...rest.map((s) => s.last_seen_at)) });
  }), []);
  useEffect(() => { void read().catch(() => { /* Signing out here still works without the count. */ }); }, [read]);
  const run = async (work: () => Promise<unknown>, out: boolean) => {
    setBusy(true);
    setProblem('');
    try { await work(); if (out) onOut(); else { await read(); here.current?.focus(); } } catch (error) { setProblem(accountWords(error)); } finally { setBusy(false); }
  };
  const count = others?.count ?? 0;
  return (
    <section aria-labelledby="acct-where">
      <h3 id="acct-where">Where you’re signed in</h3>
      <ul className="sites" aria-live="polite">
        <li><span><b>This browser</b><small>Your edits stay when you sign out</small></span><button ref={here} type="button" className="sec sm" disabled={busy} onClick={() => void run(() => signOut(), true)}>Sign out</button></li>
        {others ? (
          <li><span><b>{count ? `${count} other ${count === 1 ? 'browser' : 'browsers'}` : 'No other browsers'}</b>{count ? <small>Last used {day(others.last)}</small> : null}</span>
            {count ? <button type="button" className="sec sm" disabled={busy} onClick={() => void run(signOutOthers, false)}>Sign out there</button> : null}</li>
        ) : null}
      </ul>
      {count ? <button type="button" className="su-tb acct-all" disabled={busy} onClick={() => void run(() => signOut(true), true)}>Sign out everywhere</button> : null}
    </section>
  );
}

function Delete({ me, onDone, onPost, onBack }: { me: Me; onDone: () => void; onPost: () => void; onBack: () => void }) {
  const [plan, setPlan] = useState<AccountDeletion | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const top = useRef<HTMLHeadingElement>(null);
  const id = useId();
  const fresh = isFresh(me);
  useEffect(() => { top.current?.focus(); getAccountDeletion().then(setPlan).catch((error) => setProblem(accountWords(error))); }, []);
  const go = async () => {
    setBusy(true);
    setProblem('');
    try { await deleteAccount(typed); await readMe(); onDone(); } catch (error) { setProblem(accountWords(error)); await readMe().catch(() => null); setBusy(false); }
  };
  const words = plan?.words ?? '';
  const matches = Boolean(words) && typed.trim().replace(/\s+/g, ' ').toLowerCase() === words;
  return (
    <section className="acct-del" aria-labelledby={id}>
      <h3 id={id} ref={top} tabIndex={-1}>Delete your account</h3>
      {!plan && !problem ? <p role="status">Checking what’s in it…</p> : null}
      {plan && !plan.allowed ? <p>{DELETE_STOPS[plan.reason ?? ''] ?? 'This account can’t be deleted right now.'}</p> : null}
      {plan?.allowed ? (
        <>
          <p>This can’t be undone. Here is what happens:</p>
          <ul className="acct-share">
            <li>Your name, ways to sign in and sessions are deleted now. Anything Tiltup keeps for you on its server is deleted after that.</li>
            <li>Your edits stay in this browser. Posts already on YouTube or TikTok stay there.</li>
            <li>A record that an account was deleted is kept for security, without your name.</li>
            <li>If you sign in again later, you start with a new, empty account.</li>
          </ul>
          {!fresh ? <ConfirmButtons me={me} why="Deleting an account needs a fresh sign-in." /> : (
            <form className="acct-type" onSubmit={(e) => { e.preventDefault(); if (matches && !busy) void go(); }}>
              <label className="field"><span>Type “{words}”</span><input type="text" autoComplete="off" autoCapitalize="none" spellCheck={false} value={typed} onChange={(e) => setTyped(e.target.value)} /></label>
              <button type="submit" className="sec acct-gone" disabled={!matches || busy}>{busy ? 'Deleting…' : 'Delete my account'}</button>
            </form>
          )}
        </>
      ) : null}
      {problem ? <p role="alert" className="bad">{problem}</p> : null}
      <div className="row">
        {plan?.reason === 'channels_connected' ? <button type="button" className="sec" onClick={onPost}>Go to your channels</button> : null}
        <button type="button" className="su-tb" onClick={onBack}>Keep my account</button>
      </div>
    </section>
  );
}

/** The one place for signing in, the ways in, signing out and leaving for good. */
export default function AccountSheet({ open, onClose, onEdits, onPost }: { open: boolean; onClose: () => void; onEdits: () => void; onPost: () => void }) {
  const { me, news } = useAccount();
  const box = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  const [deleting, setDeleting] = useState(false);
  const [left, setLeft] = useState(false);
  const [said, setSaid] = useState('');
  const [problem, setProblem] = useState('');
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (open) return;
    if (el.open) el.close();
    setDeleting(false); setLeft(false); setSaid(''); setProblem('');
  }, [open]);
  // The screen changed under the keyboard, so it starts again at the top.
  const who = me?.name ?? '';
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    if (box.current?.open) title.current?.focus();
    if (who) { setLeft(false); setSaid(''); } else setDeleting(false);
  }, [who]);
  const out = (text: string) => { clearNews(); setLeft(true); setSaid(text); };
  return (
    <dialog ref={box} className="acct" aria-labelledby="acct-title" onClose={onClose} onClick={(e) => { if (e.target === box.current) onClose(); }}>
      <header>
        <h2 id="acct-title" ref={title} tabIndex={-1}>{me ? me.name : left ? said : 'Sign in to Tiltup'}</h2>
        <button type="button" className="su-ib" aria-label="Close" onClick={onClose}><SuIcon name="x" /></button>
      </header>
      <div className="acct-body">
        <p role="status" className={news?.bad ? 'acct-news bad' : 'acct-news'}>{news?.text ?? ''}</p>
        {!me ? <SignedOut left={left} onEdits={() => { onClose(); onEdits(); }} />
          : deleting ? <Delete me={me} onBack={() => { setDeleting(false); title.current?.focus(); }} onDone={() => out('Your account is deleted')} onPost={() => { onClose(); onPost(); }} />
            : (
              <>
                <Ways me={me} />
                <Browsers onOut={() => out('You’re signed out')} setProblem={setProblem} />
                {problem ? <p role="alert" className="bad">{problem}</p> : null}
                <button type="button" className="su-tb acct-leave" onClick={() => { clearNews(); setDeleting(true); }}>Delete account</button>
              </>
            )}
      </div>
    </dialog>
  );
}

/** The quiet button in the top bar. It isn't there unless this server can sign someone in. */
export function AccountButton({ onOpen }: { onOpen: () => void }) {
  const { providers, me } = useAccount();
  if (!providers.length) return null;
  const label = me ? `Account, ${me.name}` : 'Account, not signed in';
  return (
    <button type="button" className="su-ib acct-btn" aria-label={label} title={me ? me.name : 'Sign in (optional)'} onClick={onOpen}>
      {me ? <span aria-hidden="true">{[...me.name.trim()][0]?.toUpperCase() ?? ''}</span> : <SuIcon name="user" size={19} />}
    </button>
  );
}

/* ---------- The tab a site sends someone back to ---------- */

/** Never the editor itself: the edit is in the other tab, and this one only says how it went. */
export function Finished({ outcome }: { outcome: Outcome }) {
  const [now, setNow] = useState(outcome);
  const [[title, line], setWords] = useState<[string, string]>(() => (worked(outcome.ending) ? ['Checking…', ''] : endingWords(outcome)));
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState('');
  const [stuck, setStuck] = useState(false);
  const head = useRef<HTMLHeadingElement>(null);
  const stop = useRef<() => void>(() => {});
  const back = editorPath(location.pathname);
  const tell = useCallback((said: Outcome) => {
    stop.current();
    // The editor has it from here. Closing puts the person back in front of their edit.
    stop.current = tellEditor(said, () => { if (worked(said.ending)) window.close(); });
  }, []);
  const settle = useCallback(async (said: Outcome) => {
    setNow(said);
    if (!worked(said.ending)) { setWords(endingWords(said)); tell(said); return; }
    // The address alone proves nothing, so the server is asked before anything is claimed.
    try {
      const me = await readMe();
      if (!me || (said.ending === 'linked' && !me.ways.some((w) => w.provider === said.provider))) { setWords(['The sign-in didn’t finish', 'Nothing changed. Try again from your edit.']); return; }
      const [heading, words] = endingWords(said);
      setWords([heading, said.ending === 'ok' ? `You’re ${me.name} in Tiltup, signed in with ${siteName(said.provider)}.` : words]);
      tell(said);
    } catch (error) { setWords(['Tiltup couldn’t check the sign-in', accountWords(error)]); }
  }, [tell]);
  useEffect(() => { void settle(outcome); return () => stop.current(); }, [outcome, settle]);
  useEffect(() => { document.title = `${title} - Tiltup`; }, [title]);
  const close = () => { window.close(); window.setTimeout(() => setStuck(true), 250); };
  const create = async () => {
    setBusy(true);
    setProblem('');
    try { await finishSignUp(); await settle({ ending: 'ok', provider: now.provider }); head.current?.focus(); } catch (error) { setProblem(accountWords(error)); } finally { setBusy(false); }
  };
  const other: LoginProviderId = now.provider === 'google' ? 'twitch' : 'google';
  const site = siteName(now.provider);
  return (
    <main className="su acct-end">
      <div>
        <p className="brand"><TiltupMark size={26} /><b>Tiltup</b></p>
        <div role="status"><h1 ref={head} tabIndex={-1}>{title}</h1>{line ? <p className="lead">{line}</p> : null}</div>
        {now.ending === 'new' ? (
          <>
            <p className="lead">If you already use {siteName(other)} with Tiltup, sign in with that instead. You can add {site} to it afterwards.</p>
            <div className="acct-do">
              <button type="button" className="pri" disabled={busy} onClick={() => void create()}>{busy ? 'Making your account…' : 'Create my account'}</button>
              <a className="idp" href={loginUrl(other, back)}><LoginMark id={other} />Continue with {siteName(other)}</a>
            </div>
            {problem ? <p role="alert" className="bad">{problem}</p> : null}
          </>
        ) : null}
        <p className="acct-back">Your edit is still open in the other tab.</p>
        <div className="acct-do"><button type="button" className={now.ending === 'new' ? 'sec' : 'pri'} onClick={close}>{now.ending === 'new' ? 'Not now, back to my edit' : 'Back to my edit'}</button></div>
        <p role="status" className="quiet">{stuck ? 'Your browser won’t let Tiltup close this tab. Close it yourself to get back to your edit.' : ''}</p>
        <p className="quiet">Closed the other tab? <a className="link" href={back}>Open Tiltup</a></p>
      </div>
    </main>
  );
}
