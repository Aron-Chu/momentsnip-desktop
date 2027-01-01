import { useState, type MouseEvent, type ReactNode } from 'react';
import { finishedAct, openPage } from '../beta/desktop';
import { useLanded } from '../beta/Landed';
import { captioning } from '../features/quickEditor/captionNews';
import { inDesktop, TAB, WHO } from '../features/quickEditor/here';
import { totalOutputDuration } from '../features/quickEditor/model';
import { baseName, downloadBlob, type Editor } from '../pages/QuickEditor';
import Direct from './Direct';
import { SiteMark } from './SiteMark';
import { SuIcon } from './icons';
import { NoClip } from './Front';
import { CaptionNews, Feed, canCaption, type FeedApp } from './parts';
import { DAYS, loadPlan, reminder, savePlan, sayWhen, slotTime, type Plan } from './plan';
import { SITES, cleanTag, nameToTitle, nextSlot, postProblems, textFor, titleIdeas, type PostText, type SiteId } from './post';
import { postingBuilt } from './posting';

const UPLOAD: Record<SiteId, string> = {
  youtube: 'https://www.youtube.com/upload', tiktok: 'https://www.tiktok.com/tiktokstudio/upload', instagram: 'https://www.instagram.com/', facebook: 'https://www.facebook.com/reels/create',
};
const FEED: Record<SiteId, FeedApp> = { youtube: 'shorts', tiktok: 'tiktok', instagram: 'reels', facebook: 'reels' };
/** The value a date-time box wants, in the person's own time. */
const local = (at: number) => { const d = new Date(at); return new Date(at - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

export default function PostPlace({ ed, post, setPost, rewrite, exported, saved, file, onOpen, onMake, onDownload, onCaptions }: {
  ed: Editor; post: PostText; setPost: (post: PostText) => void; rewrite: (() => void) | null;
  exported: boolean; saved: boolean; file: Blob | null; onOpen: () => void; /** Checks the edit, then makes the video. */ onMake: () => void; onDownload: () => void; onCaptions: () => void;
}) {
  const [plan, setPlan] = useState<Plan>(loadPlan);
  const [tags, setTags] = useState<string | null>(null);
  const [copied, setCopied] = useState('');
  const [note, setNote] = useState('');
  const landed = useLanded();
  const [slotDay, setSlotDay] = useState('1');
  const [slotAt, setSlotAt] = useState('18:00');
  const [when, setWhen] = useState<string>('');
  const [to, setTo] = useState<SiteId>('youtube');
  const [saidWhen, setSaidWhen] = useState('');
  // What has been done for each site, until the words change.
  const [ticks, setTicks] = useState<{ words: string; done: string[] }>({ words: '', done: [] });
  if (!ed.sourceFile) return <div className="place"><NoClip title="Open a clip to write its post" onOpen={onOpen}>Tiltup drafts a title, a caption and hashtags from what’s said in it, and fits them to each site.</NoClip></div>;
  const seconds = totalOutputDuration(ed.state);
  const next = nextSlot(plan.slots, plan.posts.map((p) => p.at), new Date());
  const chosen = when ? new Date(when).getTime() : null;
  const at = chosen !== null && Number.isFinite(chosen) && chosen > Date.now() ? chosen : null;
  const change = (to: Plan) => { setPlan(to); setNote(savePlan(to) ? '' : `${WHO} won’t keep your plan. It lasts until you close the ${TAB}.`); };
  const version = JSON.stringify(post);
  const done = ticks.words === version ? ticks.done : [];
  const tick = (id: string) => setTicks((t) => ({ words: version, done: [...(t.words === version ? t.done : []).filter((x) => x !== id), id] }));
  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(id); tick(id); window.setTimeout(() => setCopied((c) => (c === id ? '' : c)), 1800); }
    catch { setNote('Couldn’t copy. Select the text and copy it yourself.'); }
  };
  const remind = () => {
    if (!at) return;
    const row = { id: crypto.randomUUID(), at, title: post.title, sites: SITES.map((s) => s.id) };
    change({ ...plan, posts: [...plan.posts, row].sort((a, b) => a.at - b.at) });
    const file = `${baseName(ed.sourceFile)}-reminder.ics`;
    downloadBlob(new Blob([reminder(row, textFor('tiktok', post).caption, Date.now())], { type: 'text/calendar' }), file);
    setSaidWhen(`Saved ${file}. Open it to put the reminder in your calendar.`);
    setWhen('');
  };
  const lines = ed.state.captions.lines.map((l) => l.text);
  const ideas = titleIdeas(lines, 4).filter((idea) => idea !== post.title).slice(0, 3);
  const { busy, text: news, failed, heardNothing } = captioning(ed.captionStatus);
  const nameOnly = !lines.length && post.title === (nameToTitle(ed.sourceFile.name) || 'New clip');
  const where = SITES.find((s) => s.id === to)!;
  const text = textFor(to, post);
  const problems = postProblems(to, post, seconds);
  const step = (id: string, title: string, note: ReactNode, act: ReactNode) => (
    <li data-done={done.includes(id) || undefined}><i aria-hidden="true">{done.includes(id) ? <SuIcon name="tick" size={15} /> : null}</i><span><b>{title}{done.includes(id) ? <em className="sr-only">, done</em> : null}</b>{note}</span>{act}</li>
  );
  // In Desktop the site opens in the person's own browser, so the step is only done once that worked.
  const openSite = (e: MouseEvent) => {
    if (!inDesktop) { tick(`${to}-o`); return; }
    e.preventDefault();
    setNote('');
    openPage(UPLOAD[to]).then(() => tick(`${to}-o`), () => setNote(`Couldn’t open ${where.name}. Go to ${UPLOAD[to]} in your browser.`));
  };
  const today = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
  const quick: Array<[string, Date]> = [
    ...(new Date().getHours() < 17 ? [['Today at 6 PM', today(0, 18)] as [string, Date]] : []), ['Tomorrow at noon', today(1, 12)], ['Tomorrow at 6 PM', today(1, 18)],
    ...(next ? [[`Your next time, ${next.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`, next] as [string, Date]] : []),
  ];
  return (
    <div className="place post">
      <section className="po-pic" aria-label="Your video">
        <div className="ck-play">
          <Feed ed={ed} title={post.title} app={FEED[to]} />
          <button type="button" className="ck-go" data-on={ed.isPlaying || undefined} aria-label={ed.isPlaying ? 'Pause' : 'Play'} onClick={ed.togglePlay}><SuIcon name={ed.isPlaying ? 'pause' : 'play'} size={26} /></button>
        </div>
        <div className="po-state">
          <span><b>{exported ? 'Your video is ready' : 'The video isn’t made yet'}</b>{exported ? (landed?.state === 'saving' ? 'Saving it to your downloads…' : landed?.state === 'lost' ? 'It didn’t reach your downloads. Save it again.' : saved ? 'It’s in your downloads.' : 'Download it to add it to a site.') : 'Tiltup checks the edit, then makes it.'}</span>
          {exported && saved && landed?.id != null ? <button type="button" className="sec sm" onClick={() => { setNote(''); finishedAct(landed.id!, 'show').catch((why) => setNote(String(why))); }}>Show in folder</button>
            : exported ? <button type="button" className={saved ? 'sec sm' : 'pri'} onClick={onDownload}><SuIcon name="down" size={17} />{saved ? 'Download again' : 'Download'}</button>
            : <button type="button" className="pri" onClick={onMake}>Make the video</button>}
        </div>
      </section>

      <section className="po-form" aria-labelledby="post-head">
        <div className="row"><h1 id="post-head" className="grow">Write the post</h1>
          {rewrite ? <button type="button" className="su-tb" onClick={() => { rewrite(); setTags(null); }}><SuIcon name="redo" size={16} />Start over from the clip</button> : null}
        </div>
        <label className="field"><span>Title<em className={post.title.length > 100 ? 'bad' : undefined}>{post.title.length} of 100</em></span>
          <input type="text" value={post.title} aria-invalid={post.title.length > 100} onChange={(e) => setPost({ ...post, title: e.target.value })} /></label>
        {ideas.length ? <div className="ideas" role="group" aria-label="Titles from what’s said">{ideas.map((idea) => <button key={idea} type="button" className="chip" onClick={() => setPost({ ...post, title: idea })}>{idea}</button>)}</div> : null}
        <CaptionNews status={ed.captionStatus} />
        {nameOnly ? (
          <div className="fix"><SuIcon name="cap" />
            <span className={failed ? 'bad' : undefined}><b>This title is only the file’s name</b>{(canCaption(ed) && news) || (heardNothing || !canCaption(ed) ? 'Say what happens in it. Nothing is said in the clip to write from.' : 'With captions, Tiltup can write it from what’s said.')}</span>
            {canCaption(ed) && !heardNothing ? <button type="button" className="sec sm" onClick={onCaptions}>{busy ? 'Stop' : failed ? 'Try again' : 'Make captions'}</button> : null}
          </div>
        ) : null}
        <label className="field"><span>Caption<em className={post.caption.length > 2200 ? 'bad' : undefined}>{post.caption ? `${post.caption.length.toLocaleString()} of 2,200` : 'You can leave it empty'}</em></span>
          <textarea rows={4} aria-invalid={post.caption.length > 2200} value={post.caption} placeholder="Say more about it" onChange={(e) => setPost({ ...post, caption: e.target.value })} /></label>
        <label className="field"><span>Hashtags<em>{post.tags.length || 'None yet'}</em></span>
          <input type="text" autoCapitalize="none" spellCheck={false} placeholder="#funny #nature" value={tags ?? post.tags.map((t) => `#${t}`).join(' ')}
            onChange={(e) => { setTags(e.target.value); setPost({ ...post, tags: e.target.value.split(/[\s,]+/).map(cleanTag).filter(Boolean) }); }} onBlur={() => setTags(null)} /></label>
      </section>

      <section className="po-when" aria-labelledby="go-head">
        <div>
          <h2 id="go-head">Put it up</h2>
          <div className="po-sites" role="group" aria-label="Site">
            {SITES.map((s) => <button key={s.id} type="button" aria-pressed={to === s.id} onClick={() => setTo(s.id)}><SiteMark id={s.id} size={22} />{s.name.replace(/ (Shorts|Reels)$/, '')}</button>)}
          </div>
          {problems.length ? <ul className="po-bad">{problems.map((p) => <li key={p.text}><SuIcon name="warn" size={17} />{p.text}</li>)}</ul> : null}
          <ol className="po-steps">
            {text.title ? step(`${to}-t`, 'Copy the title', <q>{text.title}</q>, <button type="button" className="sec sm" aria-label={`Copy the ${where.name} title`} onClick={() => void copy(`${to}-t`, text.title)}>{copied === `${to}-t` ? 'Copied' : 'Copy'}</button>) : null}
            {text.caption ? step(`${to}-c`, text.title ? 'Copy the description' : 'Copy the caption', <q>{text.caption}</q>, <button type="button" className="sec sm" aria-label={`Copy the ${where.name} ${text.title ? 'description' : 'caption'}`} onClick={() => void copy(`${to}-c`, text.caption)}>{copied === `${to}-c` ? 'Copied' : 'Copy'}</button>) : null}
            {step(`${to}-o`, `Open ${where.name}`, exported ? 'Add the video there and paste.' : 'Make the video first, then add it there.', <a className="sec sm" href={UPLOAD[to]} target="_blank" rel="noopener noreferrer" aria-label={`Open ${where.name}`} onClick={openSite}>Open</a>)}
          </ol>
          <p className="sr-only" role="status">{copied ? 'Copied' : ''}</p>
        </div>

        {postingBuilt ? <Direct post={post} video={exported ? file : null} at={at} /> : null}
        {plan.posts.length ? (
          <div><h2>Planned</h2>
            <ul className="slots">{plan.posts.map((p) => (
              <li key={p.id}><span>{p.title || 'Untitled'}<br /><em>{sayWhen(p.at)}</em></span><button type="button" className="su-ib" aria-label={`Remove ${p.title || 'this plan'}`} onClick={() => change({ ...plan, posts: plan.posts.filter((x) => x.id !== p.id) })}><SuIcon name="x" size={16} /></button></li>
            ))}</ul></div>
        ) : null}

        <details className="more" open={postingBuilt || undefined}>
          <summary>{postingBuilt ? 'Pick a time' : 'Post it later'}<SuIcon name="chev" size={16} /></summary>
          <div className="po-later">
            <div className="ideas" role="group" aria-label="A time to post">{quick.map(([name, time]) => <button key={name} type="button" className="chip" aria-pressed={when === local(time.getTime())} onClick={() => { setSaidWhen(''); setWhen(local(time.getTime())); }}>{name}</button>)}</div>
            <label className="field"><span>Or another time{postingBuilt ? <em>Empty means now</em> : null}</span>
              <input type="datetime-local" value={when} min={local(Date.now())} onChange={(e) => { setSaidWhen(''); setWhen(e.target.value); }} /></label>
            {when && !at ? <p className="bad" role="alert">That time has passed.</p> : null}
            <button type="button" className="sec" disabled={!at} onClick={remind}><SuIcon name="clock" size={16} />Add to my calendar</button>
            <p className="quiet" role="status">{saidWhen || 'You get a calendar file with the words inside.'}</p>
        <h3>Your weekly times</h3>
          {plan.slots.length ? (
            <ul className="slots" style={{ marginTop: 8 }}>
              {plan.slots.map((s) => (
                <li key={`${s.day}-${s.minutes}`}><span>{DAYS[s.day]}, {slotTime(s.minutes)}</span>
                  <button type="button" className="su-ib" aria-label={`Remove ${DAYS[s.day]} ${slotTime(s.minutes)}`} onClick={() => change({ ...plan, slots: plan.slots.filter((x) => x !== s) })}><SuIcon name="x" size={16} /></button></li>
              ))}
            </ul>
          ) : <p className="quiet">Add the times you like to post. Tiltup fills the next free one.</p>}
          <form className="slot-add" style={{ marginTop: 8 }} onSubmit={(e) => {
            e.preventDefault();
            const [h, m] = slotAt.split(':').map(Number);
            const slot = { day: Number(slotDay), minutes: h * 60 + m };
            if (!Number.isFinite(slot.minutes) || plan.slots.some((s) => s.day === slot.day && s.minutes === slot.minutes)) return;
            change({ ...plan, slots: [...plan.slots, slot].sort((a, b) => a.day - b.day || a.minutes - b.minutes) });
          }}>
            <select aria-label="Day" value={slotDay} onChange={(e) => setSlotDay(e.target.value)}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
            <input type="time" aria-label="Time" required value={slotAt} onChange={(e) => setSlotAt(e.target.value)} />
            <button type="submit" className="sec">Add</button>
          </form>
          </div>
        </details>
        {note ? <p role="alert" className="bad">{note}</p> : null}
      </section>
    </div>
  );
}
