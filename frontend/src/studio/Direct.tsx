import { useCallback, useEffect, useRef, useState } from 'react';
import { resetClipperAuthFailure } from '../api/transport.js';
import { ConfirmButtons, SignInButtons } from './AccountSheet';
import { accountsBuilt, isFresh, onSignIn, readMe, useAccount } from './account';
import { sayWhen } from './plan';
import { textFor, type PostText } from './post';
import {
  PostingError, cancelPost, connectAccount, createPost, disconnect, onOutcome, outcomeOf, postingWords, readAccounts, readOptions, readPosts, readSites, sendFile, stateWords,
  type Account, type AccountOptions, type Outcome, type PostSite, type SentPost,
} from './posting';

const PRIVACY: Record<string, string> = {
  public: 'Everyone', unlisted: 'Anyone with the link', private: 'Only you',
  PUBLIC_TO_EVERYONE: 'Everyone', MUTUAL_FOLLOW_FRIENDS: 'Friends', FOLLOWER_OF_CREATOR: 'Followers', SELF_ONLY: 'Only you',
};
const why = (error: unknown): string => (error instanceof PostingError ? error.message : 'Tiltup’s posting service didn’t answer. Try again in a moment.');

const failedWords = (o: Outcome | null) => (o && o.failed !== null ? postingWords(o.failed) : '');

type Choices = { privacy: string; kids: '' | 'yes' | 'no'; altered: boolean; comments: boolean; duet: boolean; stitch: boolean; mine: boolean; paid: boolean; approved: boolean };
const FRESH: Choices = { privacy: '', kids: '', altered: false, comments: false, duet: false, stitch: false, mine: false, paid: false, approved: false };

/** One account, everything the site wants the person to choose for themselves, and one send button. */
function Send({ account, site, post, video, at, onSent }: { account: Account; site: PostSite; post: PostText; video: Blob | null; at: number | null; onSent: () => void }) {
  const draft = !site.modes.includes('post');
  const [options, setOptions] = useState<AccountOptions | null>(null);
  const [pick, setPick] = useState<Choices>(FRESH);
  const [busy, setBusy] = useState('');
  const [problem, setProblem] = useState('');
  const key = useRef(crypto.randomUUID());
  const words = textFor(site.id, post);
  const shown = `${words.title}\n${words.caption}`;
  useEffect(() => {
    if (draft) return;
    let current = true;
    readOptions(account.id).then((o) => { if (current) setOptions(o); }).catch((e) => { if (current) setProblem(why(e)); });
    return () => { current = false; };
  }, [account.id, draft]);
  // What was approved is exactly what was on screen, so any change asks again.
  useEffect(() => { setPick((p) => ({ ...p, approved: false })); key.current = crypto.randomUUID(); }, [shown, at, video]);
  const set = (patch: Partial<Choices>) => { key.current = crypto.randomUUID(); setPick((p) => ({ ...p, approved: false, ...patch })); };
  const later = at !== null && !(draft && site.schedule === 'on_site');
  const locked = later && site.id === 'youtube';
  const privacy = locked ? 'public' : pick.privacy;
  const ready = Boolean(video) && pick.approved && !busy && (draft || (privacy && (site.id !== 'youtube' || pick.kids)));
  const box = (name: keyof Choices, label: string, disabled = false) => (
    <label className="row"><input type="checkbox" checked={Boolean(pick[name])} disabled={disabled} onChange={(e) => set({ [name]: e.target.checked } as Partial<Choices>)} />{label}</label>
  );
  async function send() {
    if (!video || !ready) return;
    setProblem('');
    try {
      setBusy('Sending the file to Tiltup…');
      const file = await sendFile(video);
      setBusy('Handing it over…');
      await createPost({
        idempotency_key: key.current, account_id: account.id, file_id: file.id, file_sha256: file.sha256, approved: true, rights_confirmed: true,
        mode: draft ? 'draft' : 'post', publish_at: at,
        ...(draft ? { title: '', description: '', tags: [], privacy: '' } : {
          // TikTok has one text field, and calls it the title.
          ...(site.id === 'youtube' ? { title: words.title, description: words.caption, tags: post.tags } : { title: words.caption, description: '', tags: [] }),
          privacy, synthetic_media: pick.altered,
          ...(site.id === 'youtube' ? { made_for_kids: pick.kids === 'yes' }
            : { allow_comments: pick.comments, allow_duet: pick.duet, allow_stitch: pick.stitch, your_brand: pick.mine, branded_content: pick.paid }),
        }),
      });
      setPick(FRESH);
      key.current = crypto.randomUUID();
      onSent();
    } catch (e) {
      setProblem(why(e));
    } finally {
      setBusy('');
    }
  }
  return (
    <div className="nextup" role="group" aria-label={`Send to ${site.name}`}>
      <b>{account.name}</b>
      {draft ? <p className="quiet">This lands in your TikTok inbox. You add the caption and post it there.</p> : (
        <>
          <label className="field"><span>Who can see it</span>
            <select value={privacy} disabled={locked || !options} onChange={(e) => set({ privacy: e.target.value })}>
              <option value="" disabled>Choose</option>
              {(options?.privacy ?? []).map((p) => <option key={p} value={p}>{PRIVACY[p] ?? p}</option>)}
            </select>
          </label>
          {locked ? <p className="quiet">It uploads now as private, and YouTube makes it public at that time.</p> : null}
          {site.id === 'youtube' ? (
            <>
              <label className="field"><span>Is it made for kids?</span>
                <select value={pick.kids} onChange={(e) => set({ kids: e.target.value as Choices['kids'] })}><option value="" disabled>Choose</option><option value="no">No</option><option value="yes">Yes</option></select>
              </label>
            </>
          ) : (
            <>
              {box('comments', 'Allow comments', options?.comments === false)}{box('duet', 'Allow duets', options?.duet === false)}{box('stitch', 'Allow stitches', options?.stitch === false)}
              {box('mine', 'It promotes my own brand')}{box('paid', 'It’s a paid partnership')}
              <p className="quiet">By posting, you agree to TikTok’s <a className="link" href="https://www.tiktok.com/legal/page/global/music-usage-confirmation/en" target="_blank" rel="noopener noreferrer">Music Usage Confirmation</a>.</p>
            </>
          )}
          {box('altered', 'It shows realistic altered or AI-made footage')}
        </>
      )}
      {box('approved', draft ? 'I have the rights to this video and want to send it' : 'I have the rights to this video and want to post it as shown')}
      {!video ? <p className="quiet">Export the video in Check first.</p> : null}
      <button type="button" className="pri" disabled={!ready} onClick={() => void send()}>{busy ? 'Sending…' : draft ? 'Send to TikTok' : later ? `Schedule on ${site.name}` : `Post to ${site.name}`}</button>
      {later && at ? <p className="quiet">{sayWhen(at)}</p> : null}
      {busy ? <p role="status" className="quiet">{busy}</p> : null}
      {problem ? <p role="alert" className="bad">{problem}</p> : null}
    </div>
  );
}

export default function Direct({ post, video, at }: { post: PostText; video: Blob | null; at: number | null }) {
  const [sites, setSites] = useState<PostSite[] | null>(null);
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [posts, setPosts] = useState<SentPost[]>([]);
  const [open, setOpen] = useState('');
  const [leaving, setLeaving] = useState('');
  const [note, setNote] = useState(() => failedWords(outcomeOf(location.search)));
  const { me, providers } = useAccount();
  const [out, setOut] = useState(false);
  /** The site that waits for a fresh sign-in, and the one whose tab the browser blocked. */
  const [waiting, setWaiting] = useState<PostSite | null>(null);
  const [blocked, setBlocked] = useState<{ name: string; url: string } | null>(null);
  const refresh = useCallback(async () => {
    try {
      const found = await readSites();
      setOut(false);
      if (!found.enabled) { setSites([]); return; }
      const [a, p] = await Promise.all([readAccounts(), readPosts()]);
      setSites(found.items); setAccounts(a); setPosts(p);
    } catch (e) {
      if (e instanceof PostingError && e.status === 401) { setOut(true); setSites([]); setAccounts([]); setPosts([]); setOpen(''); setWaiting(null); return; }
      setSites((s) => s ?? []);
      setNote(why(e));
    }
  }, []);
  const moving = posts.some((p) => ['ready', 'submitting', 'processing', 'submitted_ambiguous', 'retry_wait'].includes(p.state));
  // Someone else, or nobody, is signed in now, so what is listed here is asked for again.
  useEffect(() => { void refresh(); }, [refresh, me?.name]);
  // Without the account screens, the sign-in happened somewhere else in Tiltup.
  useEffect(() => (accountsBuilt ? undefined : onSignIn(() => { resetClipperAuthFailure(); void refresh(); })), [refresh]);
  useEffect(() => onOutcome((o) => { setNote(failedWords(o)); void refresh(); }), [refresh]);
  useEffect(() => {
    if (!moving) return;
    const timer = window.setInterval(() => void refresh(), 4000);
    return () => window.clearInterval(timer);
  }, [moving, refresh]);
  const connect = (site: PostSite) => {
    setNote('');
    setBlocked(null);
    setWaiting(null);
    void connectAccount(site.id).then((url) => setBlocked(url ? { name: site.name, url } : null)).catch((e) => {
      if (accountsBuilt && me?.ways.length && e instanceof PostingError && e.code === 'recent_sign_in_required') void readMe().then(() => setWaiting(site)).catch(() => setNote(why(e)));
      else setNote(why(e));
    });
  };
  const act = (work: Promise<unknown>) => void work.then(() => refresh()).catch((e) => setNote(why(e)));

  if (!sites) return <p className="quiet" role="status">Looking for your accounts…</p>;
  return (
    <section aria-labelledby="direct-head">
      <h2 id="direct-head">Post from here</h2>
      {note ? <p role="alert" className="bad">{note}</p> : null}
      {out ? (providers.length ? (
        <div className="acct-in"><p>Sign in to connect your channels and post from here. Your edit stays open.</p><SignInButtons /></div>
      ) : <p className="quiet">Posting from here needs a sign-in, and none is set up on this server. You can still post the video yourself with the steps above.</p>) : null}
      {!sites.length && !note && !out ? <p className="quiet">Posting is turned off on this server.</p> : null}
      <ul className="sites">
        {sites.map((s) => {
          const account = accounts.find((a) => a.site === s.id);
          return (
            <li key={s.id}>
              <span><b>{s.name}</b><small>{!s.ready ? 'Not set up on this server yet' : !account ? 'Not connected' : account.status === 'connected' ? account.name : 'Needs connecting again'}</small></span>
              <span className="row">
                {account?.status === 'connected' ? <button type="button" className="sec" aria-expanded={open === account.id} onClick={() => setOpen(open === account.id ? '' : account.id)}>{open === account.id ? 'Close' : 'Post'}</button>
                  : s.ready ? <button type="button" className="sec" onClick={() => connect(s)}>Connect</button> : null}
                {account ? <button type="button" className="su-tb" onClick={() => setLeaving(account.id)}>Disconnect</button> : null}
              </span>
              {waiting?.id === s.id && me ? (
                <div style={{ gridColumn: '1 / -1' }}>
                  {isFresh(me) ? <p role="status">Thanks. Press Connect to carry on.</p> : <ConfirmButtons me={me} why={`Connecting ${s.name} lets Tiltup post there for you.`} />}
                </div>
              ) : null}
              {blocked?.name === s.name ? <p role="status">Your browser blocked the new tab. <a className="link" href={blocked.url} target="_blank" rel="noopener noreferrer" onClick={() => setBlocked(null)}>Open {s.name}</a></p> : null}
              {account && leaving === account.id ? (
                <div className="ask" style={{ gridColumn: '1 / -1' }}><span>Disconnect {account.name}? Posts still waiting are canceled, and Tiltup’s access is deleted.</span>
                  <span className="row"><button type="button" className="sec" onClick={() => { setLeaving(''); setOpen(''); act(disconnect(account.id)); }}>Disconnect</button><button type="button" className="su-tb" onClick={() => setLeaving('')}>Keep it</button></span></div>
              ) : null}
              {account && open === account.id ? <div style={{ gridColumn: '1 / -1' }}><Send account={account} site={s} post={post} video={video} at={at} onSent={() => { setOpen(''); void refresh(); }} /></div> : null}
            </li>
          );
        })}
      </ul>
      {posts.length ? (
        <>
          <h2 style={{ marginTop: 18 }}>Sent and waiting</h2>
          <ul className="sites" aria-live="polite">
            {posts.map((p) => (
              <li key={p.id}>
                <span><b>{p.title || 'TikTok draft'}</b><small>{p.account_name ? `${p.account_name}. ` : ''}{stateWords(p)}{p.publish_at && !p.error ? `, ${sayWhen(p.publish_at)}` : ''}</small></span>
                {p.can_cancel ? <button type="button" className="sec sm" onClick={() => act(cancelPost(p.id))}>Cancel</button>
                  : p.url && /^https:/.test(p.url) ? <a className="sec sm" href={p.url} target="_blank" rel="noopener noreferrer">Open</a> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}
