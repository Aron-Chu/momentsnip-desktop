import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { finishedAct, openPage } from '../beta/desktop';
import { useLanded } from '../beta/Landed';
import { lettersNote } from '../features/quickEditor/captionFonts';
import { captioning } from '../features/quickEditor/captionNews';
import { inDesktop, TAB, WHO } from '../features/quickEditor/here';
import { getOutputDimensions, totalOutputDuration } from '../features/quickEditor/model';
import { Segmented } from '../features/quickEditor/ui';
import { baseName, downloadBlob, type Editor } from '../pages/QuickEditor';
import { isCaptioned, runChecks, type CheckRow } from './checks';
import Direct from './Direct';
import type { Tool } from './Editor';
import { SuIcon, type IconName } from './icons';
import { CaptionNews, canCaption, type Change, type FeedApp } from './parts';
import { DAYS, loadPlan, reminder, savePlan, sayWhen, slotTime, type Plan } from './plan';
import { SITES, cleanTag, nameToTitle, nextSlot, postProblems, secondsText, textFor, titleIdeas, type PostText, type SiteId } from './post';
import { postingBuilt } from './posting';
import { quickFix } from './ready';
import { SiteMark } from './SiteMark';

const RATES = [{ value: 30, label: '30' }, { value: 60, label: '60' }] as const;

/** What a row is about. One to fix gets the warning instead. */
const ABOUT: Record<string, IconName> = { opening: 'play', quiet: 'cut', captions: 'cap', letters: 'cap', titles: 'cap', unwritten: 'cap', sound: 'sound', sharp: 'wide', length: 'clock' };

const UPLOAD: Record<SiteId, string> = {
  youtube: 'https://www.youtube.com/upload', tiktok: 'https://www.tiktok.com/tiktokstudio/upload', instagram: 'https://www.instagram.com/', facebook: 'https://www.facebook.com/reels/create',
};
/** Whose buttons the picture shows while the post is for each site. */
export const FEED: Record<SiteId, FeedApp> = { youtube: 'shorts', tiktok: 'tiktok', instagram: 'reels', facebook: 'reels' };
const SITE_ORDER: readonly SiteId[] = ['tiktok', 'instagram', 'youtube', 'facebook'];

/** The value a date-time box wants, in the person's own time. */
const local = (at: number) => { const d = new Date(at); return new Date(at - d.getTimezoneOffset() * 60_000).toISOString().slice(0, 16); };

type Props = {
  ed: Editor; change: Change;
  /** Exports come out smaller unless asked otherwise. */
  smaller: boolean;
  post: PostText; setPost: (post: PostText) => void; rewrite: (() => void) | null;
  /** The site the words are for, and whose buttons are over the picture. */
  site: SiteId; setSite: (site: SiteId) => void;
  durationUs?: number;
  /** The last file made still matches the edit. */
  exported: boolean;
  /** And it has been downloaded. */
  saved: boolean;
  file: Blob | null;
  onDownload: () => void; onCaptions: () => void; onNext: () => void; onClose: () => void;
  editWith: (tool: Tool | 'trim' | 'boxes', line?: string) => void;
};

/** What could spoil it, and the button that puts it right. */
function Checks({ rows, bad, exported, ed, fix }: { rows: readonly CheckRow[]; bad: number; exported: boolean; ed: Editor; fix: (fix: NonNullable<CheckRow['fix']>) => void }) {
  const fixable = rows.some((r) => r.as === 'warn' && r.fix);
  // The length is an estimate until the video is made. A length that fits is nothing to look at.
  const maybe = rows.filter((r) => r.as === 'note' && r.id !== 'length').length;
  const fine = rows.filter((r) => r.as === 'ok' || (r.as === 'note' && r.id === 'length'));
  const row = (r: CheckRow) => (
    <li key={r.id} data-as={r.as}>
      <SuIcon name={r.as === 'ok' ? 'tick' : r.as === 'warn' ? 'warn' : ABOUT[r.id] ?? 'check'} size={20} />
      <span><b>{r.title}</b>{r.note}</span>
      {r.fix ? <button type="button" className="sec sm" onClick={() => fix(r.fix!)}>{r.fix.label}</button> : null}
    </li>
  );
  return (
    <section className="ck-list" aria-labelledby="ck-head">
      <h3 id="ck-head">{bad ? `${bad} ${bad === 1 ? 'thing' : 'things'} to fix` : exported ? 'Ready to post' : 'Ready to save'}</h3>
      <p className="lead">{ed.fontNews.problem ? 'Fix the font first. The video can’t be saved without it.' : ed.lostStickers.length ? 'Choose another picture or remove the sticker first.' : ed.cannotMake ? 'It can’t be saved here.' : bad && !fixable ? (exported ? 'You can still save it.' : 'It isn’t saved yet. You can still save it.') : bad ? `${exported ? '' : 'It isn’t saved yet. '}You can save it now and leave ${bad === 1 ? 'it, or fix it' : 'them, or fix them'} first.` : maybe ? `Nothing will get in the way. ${maybe === 1 ? 'One thing is' : `${maybe} things are`} worth a look.` : 'Nothing here will get in the way.'}</p>
      <ul>{rows.filter((r) => !fine.includes(r)).map(row)}</ul>
      {fine.length ? (
        <details className="more ck-fine">
          <summary>{fine.length === 1 ? 'One thing is' : `${fine.length} things are`} fine<SuIcon name="chev" size={16} /></summary>
          <ul>{fine.map(row)}</ul>
        </details>
      ) : null}
    </section>
  );
}

/** Everything after the edit, beside the picture: what to fix, saving the video, and the post that goes with it. */
export default function FinishPanel({ ed, change, smaller, post, setPost, rewrite, site: to, setSite, durationUs, exported, saved, file, onDownload, onCaptions, onNext, onClose, editWith }: Props) {
  const { state } = ed;
  const root = useRef<HTMLElement>(null);
  // It opens somewhere else on the screen than the button that opened it, so the keyboard goes along.
  // A short window scrolls the whole editor, and this opens at its top.
  useEffect(() => { root.current?.closest('.place')?.scrollTo({ top: 0 }); root.current?.focus({ preventScroll: true }); }, []);
  const [plan, setPlan] = useState<Plan>(loadPlan);
  // Keep spaces and commas while typing, only while this is still the same draft.
  const [tags, setTags] = useState<{ raw: string; parsed: string[] } | null>(null);
  const [copied, setCopied] = useState('');
  const [note, setNote] = useState('');
  const landed = useLanded();
  const [slotDay, setSlotDay] = useState('1');
  const [slotAt, setSlotAt] = useState('18:00');
  const [when, setWhen] = useState<string>('');
  const [saidWhen, setSaidWhen] = useState('');
  // What has been done for each site, until the words change.
  const [ticks, setTicks] = useState<{ words: string; done: string[] }>({ words: '', done: [] });
  const rows = useMemo(() => runChecks({
    state, durationUs, silences: ed.silences, missing: ed.missingBoxes, size: ed.sourceSize, recorded: ed.sourceRate,
    hasSound: Boolean(ed.sourceAudio), blocked: ed.cannotMake || null, font: ed.fontNews.problem, stickers: ed.lostStickers.map((s) => s.name), letters: lettersNote(state.captions.font, ed.fontNews.lacks), titleLacks: ed.fontNews.titleLacks,
  }), [state, durationUs, ed.silences, ed.missingBoxes, ed.sourceSize, ed.sourceRate, ed.sourceAudio, ed.cannotMake, ed.fontNews, ed.lostStickers]);

  const fix = ({ id, line }: NonNullable<CheckRow['fix']>) => {
    if (id === 'boxes') editWith('boxes');
    if (id === 'lines') editWith('captions', line);
    if (id === 'trim') editWith('trim');
    if (id === 'music') editWith('sound');
    const fixed = quickFix(id, state, ed.silences);
    if (!fixed) return;
    change(fixed.text, fixed.state);
    // The button went with the thing it fixed.
    requestAnimationFrame(() => { if (!document.activeElement || document.activeElement === document.body) root.current?.focus({ preventScroll: true }); });
  };
  const bad = rows.filter((r) => r.as === 'warn').length;
  const { width, height } = getOutputDimensions(state.aspect);
  const captioned = isCaptioned(state);
  const lines = state.captions.lines.map((l) => l.text);
  const stop = Boolean(ed.cannotMake) || !ed.timelineReady();
  const track = ed.sourceSound?.kind === 'sound' && state.segments.some((s) => !s.muted) ? ed.sourceSound.trackInfo : undefined;
  const seconds = durationUs === undefined ? totalOutputDuration(state) : durationUs / 1_000_000;

  /* ---------- The post ---------- */

  const next = nextSlot(plan.slots, plan.posts.map((p) => p.at), new Date());
  const chosen = when ? new Date(when).getTime() : null;
  const at = chosen !== null && Number.isFinite(chosen) && chosen > Date.now() ? chosen : null;
  const keepPlan = (now: Plan) => { setPlan(now); setNote(savePlan(now) ? '' : `${WHO} won’t keep your plan. It lasts until you close the ${TAB}.`); };
  const version = JSON.stringify(post);
  const done = ticks.words === version ? ticks.done : [];
  const tick = (...ids: string[]) => setTicks((t) => ({ words: version, done: [...(t.words === version ? t.done : []).filter((x) => !ids.includes(x)), ...ids] }));
  const copy = async (id: string, text: string) => {
    try { await navigator.clipboard.writeText(text); setCopied(id); tick(id); window.setTimeout(() => setCopied((c) => (c === id ? '' : c)), 1800); }
    catch { setNote('Couldn’t copy. Select the text and copy it yourself.'); }
  };
  const remind = () => {
    if (!at) return;
    const row = { id: crypto.randomUUID(), at, title: post.title, sites: SITES.map((s) => s.id) };
    keepPlan({ ...plan, posts: [...plan.posts, row].sort((a, b) => a.at - b.at) });
    const name = `${baseName(ed.sourceFile)}-reminder.ics`;
    downloadBlob(new Blob([reminder(row, textFor('tiktok', post).caption, Date.now())], { type: 'text/calendar' }), name);
    setSaidWhen(`Saved ${name}. Open it to put the reminder in your calendar.`);
    setWhen('');
  };
  const ideas = titleIdeas(lines, 4).filter((idea) => idea !== post.title).slice(0, 3);
  const { busy, text: news, failed, heardNothing } = captioning(ed.captionStatus);
  const nameOnly = !lines.length && post.title === (nameToTitle(ed.sourceFile?.name ?? '') || 'New clip');
  const where = SITES.find((s) => s.id === to)!;
  const text = textFor(to, post);
  const problems = postProblems(to, post, seconds);
  const step = (id: string, title: string, about: ReactNode, act: ReactNode) => (
    <li data-done={done.includes(id) || undefined}><i aria-hidden="true">{done.includes(id) ? <SuIcon name="tick" size={15} /> : null}</i><span><b>{title}{done.includes(id) ? <em className="sr-only">, done</em> : null}</b>{about}</span>{act}</li>
  );
  /** What opening the site copies on the way: its title, or the description where it has none. Words copied by hand stay on the clipboard. */
  const along = done.includes(`${to}-t`) || done.includes(`${to}-c`) ? null : text.title ? { id: `${to}-t`, name: 'title', words: text.title } : text.caption ? { id: `${to}-c`, name: 'description', words: text.caption } : null;
  // In Desktop the site opens in the person's own browser, so the step is only done once that worked.
  const openSite = (e: MouseEvent) => {
    setNote('');
    if (along) void copy(along.id, along.words);
    if (!inDesktop) { tick(`${to}-o`); return; }
    e.preventDefault();
    openPage(UPLOAD[to]).then(() => tick(`${to}-o`), () => setNote(`Couldn’t open ${where.name}. Go to ${UPLOAD[to]} in your browser.`));
  };
  const today = (days: number, hour: number) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(hour, 0, 0, 0); return d; };
  const quick: Array<[string, Date]> = [
    ...(new Date().getHours() < 17 ? [['Today at 6 PM', today(0, 18)] as [string, Date]] : []), ['Tomorrow at noon', today(1, 12)], ['Tomorrow at 6 PM', today(1, 18)],
    ...(next ? [[`Your next time, ${next.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' })}`, next] as [string, Date]] : []),
  ];
  const long = seconds > where.maxSeconds ? `Too long for ${where.name}` : seconds < where.minSeconds ? `Too short for ${where.name}` : '';
  return (
    <section className="fp" aria-labelledby="fp-head" ref={root} tabIndex={-1}>
      <div className="fp-in">
        <header><h2 id="fp-head">Finish</h2><button type="button" className="su-ib" aria-label="Close Finish" title="Close (Esc)" onClick={onClose}><SuIcon name="x" /></button></header>
        <Checks rows={rows} bad={bad} exported={exported} ed={ed} fix={fix} />

        <section className="po-form" aria-labelledby="post-head">
          <div className="row"><h3 id="post-head" className="grow" tabIndex={-1}>Your post</h3>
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
          <label className="field"><span>Description<em className={post.caption.length > 2200 ? 'bad' : undefined}>{post.caption ? `${post.caption.length.toLocaleString()} of 2,200` : 'You can leave it empty'}</em></span>
            <textarea rows={3} aria-invalid={post.caption.length > 2200} value={post.caption} placeholder="Say more about it" onChange={(e) => setPost({ ...post, caption: e.target.value })} /></label>
          <label className="field"><span>Hashtags<em>{post.tags.length || 'None yet'}</em></span>
            <input type="text" autoCapitalize="none" spellCheck={false} placeholder="#funny #nature" value={tags?.parsed === post.tags ? tags.raw : post.tags.map((t) => `#${t}`).join(' ')}
              onChange={(e) => {
                const raw = e.target.value;
                const parsed = raw.split(/[\s,]+/).map(cleanTag).filter(Boolean);
                setTags({ raw, parsed });
                setPost({ ...post, tags: parsed });
              }} onBlur={() => setTags(null)} /></label>
        </section>

        <section className="po-when" aria-labelledby="go-head">
          <h3 id="go-head">Put it up</h3>
          <div className="po-sites" role="group" aria-label="Site">
            {SITE_ORDER.map((id) => <button key={id} type="button" aria-pressed={to === id} onClick={() => setSite(id)}><SiteMark id={id} size={22} />{SITES.find((s) => s.id === id)!.name.replace(/ (Shorts|Reels)$/, '')}</button>)}
          </div>
          {problems.length ? <ul className="po-bad">{problems.map((p) => <li key={p.text}><SuIcon name="warn" size={17} />{p.text}</li>)}</ul> : null}
          <ol className="po-steps">
            {text.title ? step(`${to}-t`, 'Copy the title', <q>{text.title}</q>, <button type="button" className="sec sm" aria-label={`Copy the ${where.name} title`} onClick={() => void copy(`${to}-t`, text.title)}>{copied === `${to}-t` ? 'Copied' : 'Copy'}</button>) : null}
            {text.caption ? step(`${to}-c`, 'Copy the description', <q>{text.caption}</q>, <button type="button" className="sec sm" aria-label={`Copy the ${where.name} description`} onClick={() => void copy(`${to}-c`, text.caption)}>{copied === `${to}-c` ? 'Copied' : 'Copy'}</button>) : null}
            {step(`${to}-o`, `Open ${where.name}`, `${along ? `Copies the ${along.name} on the way. ` : ''}${exported ? 'Add the video there and paste.' : 'Save the video first, then add it there.'}`, <a className={exported && saved ? 'pri sm' : 'sec sm'} href={UPLOAD[to]} target="_blank" rel="noopener noreferrer" aria-label={`Open ${where.name}`} onClick={openSite}>Open</a>)}
          </ol>
          <p className="sr-only" role="status">{copied ? 'Copied' : ''}</p>
          {note ? <p role="alert" className="bad">{note}</p> : null}

          {postingBuilt ? <Direct post={post} video={exported ? file : null} at={at} /> : null}
          {plan.posts.length ? (
            <div><h4>Planned</h4>
              <ul className="slots">{plan.posts.map((p) => (
                <li key={p.id}><span>{p.title || 'Untitled'}<br /><em>{sayWhen(p.at)}</em></span><button type="button" className="su-ib" aria-label={`Remove ${p.title || 'this plan'}`} onClick={() => keepPlan({ ...plan, posts: plan.posts.filter((x) => x.id !== p.id) })}><SuIcon name="x" size={16} /></button></li>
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
              <h4>Your weekly times</h4>
              {plan.slots.length ? (
                <ul className="slots">
                  {plan.slots.map((s) => (
                    <li key={`${s.day}-${s.minutes}`}><span>{DAYS[s.day]}, {slotTime(s.minutes)}</span>
                      <button type="button" className="su-ib" aria-label={`Remove ${DAYS[s.day]} ${slotTime(s.minutes)}`} onClick={() => keepPlan({ ...plan, slots: plan.slots.filter((x) => x !== s) })}><SuIcon name="x" size={16} /></button></li>
                  ))}
                </ul>
              ) : <p className="quiet">Add the times you like to post. Tiltup fills the next free one.</p>}
              <form className="slot-add" onSubmit={(e) => {
                e.preventDefault();
                const [h, m] = slotAt.split(':').map(Number);
                const slot = { day: Number(slotDay), minutes: h * 60 + m };
                if (!Number.isFinite(slot.minutes) || plan.slots.some((s) => s.day === slot.day && s.minutes === slot.minutes)) return;
                keepPlan({ ...plan, slots: [...plan.slots, slot].sort((a, b) => a.day - b.day || a.minutes - b.minutes) });
              }}>
                <select aria-label="Day" value={slotDay} onChange={(e) => setSlotDay(e.target.value)}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
                <input type="time" aria-label="Time" required value={slotAt} onChange={(e) => setSlotAt(e.target.value)} />
                <button type="submit" className="sec">Add</button>
              </form>
            </div>
          </details>
        </section>

        <details className="more">
          <summary>Other files<SuIcon name="chev" size={16} /></summary>
          <div className="files">
            {captioned ? <button type="button" disabled={stop} onClick={() => ed.makeFromReview(false, smaller)}><SuIcon name="down" size={17} />Without captions<em>.mp4</em></button> : null}
            <button type="button" disabled={stop} onClick={() => ed.makeFromReview(captioned, !smaller)}><SuIcon name="down" size={17} />{smaller ? 'Best quality' : 'Smaller file'}<em>.mp4</em></button>
            <button type="button" disabled={!lines.length} onClick={() => ed.handleExportSubtitles('srt')}><SuIcon name="cap" size={17} />Subtitles<em>{lines.length ? '.srt' : 'No captions yet'}</em></button>
            <button type="button" disabled={!lines.length} onClick={() => ed.handleExportSubtitles('vtt')}><SuIcon name="cap" size={17} />Subtitles for the web<em>{lines.length ? '.vtt' : 'No captions yet'}</em></button>
          </div>
        </details>
      </div>

      <section className="ck-exp" aria-label="Save the video">
        {exported ? (
          <p className="po-state" role="status"><b>{long || (saved && landed?.state !== 'lost' && landed?.state !== 'saving' ? 'Saved' : 'Your video is ready')}</b>{landed?.state === 'saving' ? 'Saving it to your downloads…' : landed?.state === 'lost' ? 'It didn’t reach your downloads. Save it again.' : saved ? 'It’s in your downloads.' : 'Save it to add it to a site.'}</p>
        ) : <p className="quiet">{width} × {height}, {state.fps} frames a second, {secondsText(seconds)} s. Made on this device. Nothing is uploaded.{track ? ` ${track}` : ''}</p>}
        {(ed.sourceRate ?? 0) > 45 && <div className="ck-fps"><span>Frames a second</span><Segmented label="Frames a second" options={RATES} value={state.fps} onChange={ed.handleFps} size="sm" /></div>}
        <div className="row">
          {!exported ? <button type="button" className="pri" disabled={stop} onClick={() => ed.makeFromReview(captioned, smaller)}><SuIcon name="down" size={18} />{bad && !stop && !ed.lostStickers.length ? 'Save it anyway' : 'Save the video'}</button>
            : !saved ? <button type="button" className="pri" onClick={onDownload}><SuIcon name="down" size={18} />Save the video</button>
              : (
                <>
                  <button type="button" className="sec" onClick={onDownload}><SuIcon name="down" size={17} />Save it again</button>
                  {landed?.id != null ? <button type="button" className="sec" onClick={() => { setNote(''); finishedAct(landed.id!, 'show').catch((why) => setNote(String(why))); }}><SuIcon name="folder" size={17} />Show in folder</button> : null}
                  <button type="button" className="sec" onClick={onNext}><SuIcon name="plus" size={17} />Next clip</button>
                </>
              )}
        </div>
      </section>
    </section>
  );
}
