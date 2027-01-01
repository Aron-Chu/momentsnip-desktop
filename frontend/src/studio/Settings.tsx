import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { HELP_PAGE, HERE, inDesktop, TAB, WHO } from '../features/quickEditor/here';
import { renderCompositeFrame } from '../features/quickEditor/canvasRenderer';
import { keepEdits, keepEditsMs, listEdits, recoveryEnabled, setKeepEdits, setRecovery, type KeepEdits } from '../features/quickEditor/editStore';
import { FORMATS } from '../features/quickEditor/formats';
import { CAPTION_ROWS } from '../features/quickEditor/fx/catalog';
import { createInitialEditorState, getOutputDimensions } from '../features/quickEditor/model';
import { setSingleKeys, singleKeysOn } from '../features/quickEditor/singleKeys';
import type { Editor } from '../pages/QuickEditor';
import { accountsBuilt, getAccount, siteName, useAccount } from './account';
import { postingBuilt } from './posting';
import type { ClipRow } from './rows';
import { protectionWords, useProtection } from './protection';
import { SuIcon, type IconName } from './icons';
import { Tile, Tiles, useDemoFrames } from './media';
import { Switch, plain } from './parts';
import { CAPTION_DEMO } from './Tools';
import { ACCENTS, LAYOUTS, LOOKS, SEE, SHAPES, START, getPrefs, needsCamera, setPrefs, startWith, watchPrefs, type Prefs } from './prefs';
import { SHORTCUTS } from './shortcuts';

export const usePrefs = (): Prefs => useSyncExternalStore(watchPrefs, getPrefs);

const GROUPS = [['look', 'Appearance'], ['start', 'New clips'], ['words', 'Words and sound'], ['saving', 'Saving'], ['help', 'Shortcuts'], ['account', 'Account'], ['about', 'About']] as const;
type Group = (typeof GROUPS)[number][0];
/** A phone or tablet with no mouse: keyboard shortcuts would only be in the way. */
const touchOnly = () => window.matchMedia('(hover: none) and (pointer: coarse)').matches;

const LOOK_WORDS: Record<Prefs['look'], [string, string]> = {
  studio: ['Studio', 'Dark and quiet'],
  glass: ['Glass', 'Your clip glows through'],
  bold: ['Bold', 'One loud color'],
  daylight: ['Daylight', 'For bright rooms'],
};
const ACCENT_WORDS: Record<Prefs['accent'], string> = { violet: 'Violet', coral: 'Coral', teal: 'Teal', sky: 'Sky', sun: 'Sun' };
const KEEPS: ReadonlyArray<[KeepEdits, string]> = [['30', '30 days'], ['365', '1 year'], ['always', 'Until I delete']];
const KEYS: ReadonlyArray<[string, string, boolean]> = [
  ['Space', 'Play or pause', false], ['S', 'Split at the playhead', true], ['Delete', 'Remove what’s picked', true], [',  .', 'One frame back or on', true],
  [SHORTCUTS.undo, 'Undo', false], [SHORTCUTS.redo, 'Redo', false], [SHORTCUTS.search, 'Search or do anything', false],
];

/** Every setting by name, for the search box. The last word is the row it opens at. */
const SETTING_ROWS: ReadonlyArray<[string, IconName, string, string]> = [
  ['Settings', 'gear', 'preferences options', ''],
  ['Appearance', 'looks', 'theme look dark light mode studio glass bold daylight', 'look'],
  ['See-through', 'looks', 'theme glass transparent transparency blur clear', 'see'],
  ['Accent color', 'color', 'theme violet coral teal sky sun', 'accent'],
  ['Spacing', 'layout', 'theme compact dense tight roomy', 'spacing'],
  ['When you open a clip', 'copy', 'default start three versions compare straight to the editor skip pick', 'first'],
  ['Shape for new clips', 'layout', 'default tall square wide vertical 9:16 1:1 16:9', 'shape'],
  ['Layout for new clips', 'layout', 'default camera crop whole picture', 'layout'],
  ['Quiet gaps in new clips', 'cut', 'default silence pauses automatic', 'quiet'],
  ['Caption style for new clips', 'cap', 'default subtitles font', 'caption'],
  ['Even out the loudness', 'sound', 'default volume normalize same level', 'even'],
  ['Bleep swear words', 'cap', 'default censor profanity beep', 'bleep'],
  ['Video quality', 'down', 'export file size smaller', 'quality'],
  ['Keep my edits', 'clock', 'storage days delete expire space', 'keep'],
  ['Protect my edits', 'folder', 'browser storage space delete cleanup persistent', 'protection'],
  ['Keep undo steps', 'undo', 'history reload', 'undo'],
  ['One-key shortcuts', 'keys', 'keyboard help', 'keys'],
  ['Motion', 'play', 'animation reduce less', 'motion'],
  ['Account', 'user', 'sign in out log login google twitch delete optional', 'account'],
  ['About Tiltup', 'chat', 'version beta privacy upload data licence credits', 'about'],
  ['Start over with the settings', 'undo', 'reset default restore original', 'reset'],
];
/** The ones this screen has: a phone has no spacing to choose, and no keys to press. */
const BLANK = createInitialEditorState(6);
export const settingRows = () => SETTING_ROWS.filter(([, , , at]) => !(at === 'spacing' && window.innerWidth <= 720)
  && !(at === 'keys' && touchOnly()) && !(at === 'account' && !getAccount().providers.length) && !(at === 'protection' && inDesktop));
const same = (a: Prefs, b: Prefs) => (Object.keys(START) as Array<keyof Prefs>).every((key) => a[key] === b[key]);
const short = (name: string) => `“${name.replace(/\.[^.]+$/, '')}”`;

function Row({ id, name, note, children }: { id: string; name: string; note?: ReactNode; children: ReactNode }) {
  return <div className="set-row" data-row={id}><div><b id={`set-${id}`}>{name}</b>{note ? <p>{note}</p> : null}</div>{children}</div>;
}

/** The note is read out only after a press, so opening Settings anywhere doesn’t announce it. */
function EditProtection() {
  const [status, protect] = useProtection();
  const [pressed, setPressed] = useState(false);
  const done = status === 'protected';
  return <Row id="protection" name="Protect my edits" note={<span role={pressed ? 'status' : undefined}>{protectionWords(status)}</span>}>
    {status === 'unsupported' ? null : (
      <button type="button" className="sec" aria-disabled={done || status === 'checking' || status === 'asking' || undefined} onClick={() => { setPressed(true); void protect(); }}>
        {done ? <><SuIcon name="tick" size={17} />Protected</> : status === 'asking' ? 'Asking…' : status === 'denied' ? 'Ask again' : 'Protect edits'}
      </button>
    )}
  </Row>;
}

function Pick<T extends string>({ id, all, value, onPick }: { id: string; all: ReadonlyArray<readonly [T, string]>; value: T; onPick: (value: T) => void }) {
  return (
    <div className="seg3" role="group" aria-labelledby={`set-${id}`}>
      {all.map(([key, name]) => <button key={key} type="button" aria-pressed={key === value} onClick={() => onPick(key)}>{name}</button>)}
    </div>
  );
}

/** Something to lay out when no clip has ever been opened: a game, and the person playing it. */
function stand(): HTMLCanvasElement {
  const c = Object.assign(document.createElement('canvas'), { width: 480, height: 270 });
  const ctx = c.getContext('2d');
  if (!ctx) return c;
  const box = (color: string, x: number, y: number, w: number, h: number) => { ctx.fillStyle = color; ctx.fillRect(x, y, w, h); };
  box('#24476b', 0, 0, 480, 270);
  box('#f2b84b', 330, 40, 44, 44);
  box('#2f8a5f', 0, 190, 480, 80);
  box('#e2603f', 210, 146, 44, 44);
  box('#173553', 270, 120, 30, 70);
  const { camRect: r } = createInitialEditorState(1);
  box('#6b4fb8', r.x * 480, r.y * 270, r.w * 480, r.h * 270);
  ctx.fillStyle = '#f0c9a4';
  ctx.beginPath();
  ctx.arc((r.x + r.w / 2) * 480, (r.y + r.h * 0.45) * 270, r.h * 270 * 0.2, 0, 7);
  ctx.fill();
  box('#241a3d', (r.x + r.w * 0.24) * 480, (r.y + r.h * 0.72) * 270, r.w * 0.52 * 480, r.h * 0.28 * 270);
  return c;
}

/** The picture a new clip is shown on: the open clip, the last one, or the stand-in. */
function usePicture(ed: Editor, kept: string | null, on: boolean): HTMLCanvasElement | null {
  const frames = useDemoFrames(on ? ed.videoEl : null, on ? ed.sourceUrl : null);
  const [still, setStill] = useState<HTMLCanvasElement | null>(null);
  useEffect(() => {
    if (!on) return;
    let live = true;
    setStill(stand());
    if (!kept) return;
    const img = new Image();
    img.onload = () => {
      if (!live || img.naturalWidth < 2) return;
      const c = Object.assign(document.createElement('canvas'), { width: 480, height: Math.round((480 * img.naturalHeight) / img.naturalWidth) });
      c.getContext('2d')?.drawImage(img, 0, 0, c.width, c.height);
      setStill(c);
    };
    img.src = kept;
    return () => { live = false; };
  }, [kept, on]);
  return frames?.a ?? still;
}

function Preview({ prefs, picture }: { prefs: Prefs; picture: HTMLCanvasElement | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const state = useMemo(() => {
    const { state: made } = startWith(prefs, createInitialEditorState(6));
    return { ...made, captions: { ...made.captions, enabled: true, lines: [{ id: 'sample', start: 0, end: 6, text: 'Your words here' }] } };
  }, [prefs]);
  const { width, height } = getOutputDimensions(prefs.shape);
  const scale = 464 / Math.max(width, height * 0.7);
  useEffect(() => {
    const ctx = ref.current?.getContext('2d');
    if (!ctx || !picture) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    try { renderCompositeFrame(ctx, picture, picture.width, picture.height, state, 2.2, { filterScale: scale }); } catch { /* The words under it still say what a new clip gets. */ }
  }, [state, picture, scale]);
  const layout = plain(FORMATS.find((f) => f.id === prefs.layout)!.name);
  return (
    <aside className="set-pv" aria-label="A new clip">
      <canvas key={prefs.shape} ref={ref} width={Math.round(width * scale)} height={Math.round(height * scale)} aria-hidden="true" />
      <p>{prefs.first === 'three' && !needsCamera(prefs) ? 'In the editor, a new clip starts' : 'A new clip opens'} like this: {SHAPES.find(([id]) => id === prefs.shape)![1].split(' ')[0].toLowerCase()}, {layout.charAt(0).toLowerCase() + layout.slice(1)}{prefs.quiet === 'cut' ? ', with the quiet cut' : ''}. Captions look like this once you add them.</p>
    </aside>
  );
}

/** A small room in each look, in the color that is picked. */
function Mini({ look, accent, picture }: { look: Prefs['look']; accent: Prefs['accent']; picture: HTMLCanvasElement | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => { if (picture) ref.current?.getContext('2d')?.drawImage(picture, 0, 0, 96, 72); }, [picture]);
  return (
    <span className="set-mini" data-su-look={look} data-su-accent={accent} aria-hidden="true">
      {look === 'glass' ? <canvas ref={ref} width={96} height={72} /> : null}<i /><i /><i /><i />
    </span>
  );
}

export default function Settings({ at, ed, rows, still, onClose, onThings, onAccount, refresh }: {
  /** The row to open at, '' for the top, null when closed. */
  at: string | null; ed: Editor; rows: ClipRow[] | null; still?: string;
  onClose: () => void; onThings: () => void; onAccount: () => void; refresh: () => void;
}) {
  const open = at !== null;
  const box = useRef<HTMLDialogElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const prefs = usePrefs();
  const [group, setGroup] = useState<Group>('look');
  const [said, setSaid] = useState('');
  const [keep, setKeep] = useState(keepEdits);
  const [asking, setAsking] = useState<{ to: KeepEdits; names: string[] } | null>(null);
  const question = useRef<HTMLDivElement>(null);
  /** What was set before starting over, so the same button takes it back. */
  const [before, setBefore] = useState<Prefs | null>(null);
  const asked = useRef(false);
  const [touch] = useState(touchOnly);
  const { providers, me } = useAccount();
  const accounts = accountsBuilt && providers.length > 0;
  const groups = GROUPS.filter(([id]) => !(touch && id === 'help') && !(id === 'account' && !accounts));
  const [undo, setUndo] = useState(recoveryEnabled);
  const [keys, setKeys] = useState(singleKeysOn);
  const camera = needsCamera(prefs);
  const picture = usePicture(ed, rows?.find((r) => r.wide)?.wide ?? still ?? null, open);
  const frames = useMemo(() => (picture ? { a: picture, b: picture, key: 1 } : null), [picture]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!open) { if (el.open) el.close(); setAsking(null); setSaid(''); setBefore(null); return; }
    if (!el.open) el.showModal();
    asked.current = false;
    setKeep(keepEdits());
    setUndo(recoveryEnabled());
    setKeys(singleKeysOn());
    const find = (row: string) => body.current?.querySelector<HTMLElement>(`[data-row="${row}"], .s-${row}`);
    // See-through is only there with Glass on; without it, the looks are where to start.
    const row = at ? find(at) ?? (at === 'see' ? find('look') : null) : null;
    if (!row) { body.current?.scrollTo({ top: 0 }); return; }
    row.scrollIntoView({ block: 'center' });
    (row.matches('button') ? row : row.querySelector<HTMLElement>('[aria-pressed="true"], select, input, button'))?.focus();
  }, [open, at]);

  useEffect(() => {
    if (said !== 'Saved') return;
    const timer = window.setTimeout(() => setSaid(''), 1600);
    return () => window.clearTimeout(timer);
  }, [said]);
  const tell = (ok: boolean) => setSaid(ok ? 'Saved' : `${WHO} won’t keep settings. They last until you close the ${TAB}.`);
  const set = (change: Partial<Prefs>) => { setBefore(null); tell(setPrefs(change)); };
  const startOver = () => {
    const back = before;
    const kept = setPrefs(back ?? START);
    setBefore(back ? null : prefs);
    if (kept) setSaid(back ? 'Your settings are back' : 'Tiltup’s own settings are on');
    else tell(false);
  };

  const toKeep = () => requestAnimationFrame(() => body.current?.querySelector<HTMLElement>('[data-row="keep"] [aria-pressed="true"]')?.focus());
  const keepFor = async (to: KeepEdits, sure = false) => {
    if (!sure && keepEditsMs(to) < keepEditsMs()) {
      // Asked of the storage itself: the list on the page may still be loading.
      const edits = await listEdits().catch(() => null);
      if (!edits) { setSaid('Couldn’t read your edits, so nothing was changed.'); return; }
      const from = Date.now() - keepEditsMs(to);
      const names = edits.filter((e) => e.savedAt < from).map((e) => short(e.name));
      if (names.length) { setAsking({ to, names }); return; }
    }
    if (asking) toKeep();
    setAsking(null);
    const ok = setKeepEdits(to);
    setKeep(keepEdits());
    setSaid(ok ? 'Saved' : inDesktop ? 'Couldn’t change this. Check that this computer has free space.' : 'Couldn’t change this. Check this browser’s storage settings.');
    refresh();
  };

  useEffect(() => { if (asking) question.current?.focus(); }, [asking]);

  // On a phone the groups are a row that slides, so the lit one is brought into it.
  const tabs = useRef<HTMLElement>(null);
  useEffect(() => {
    const row = tabs.current;
    const lit = row?.querySelector<HTMLElement>('[aria-current]');
    if (row && lit) row.scrollLeft = lit.offsetLeft - row.offsetLeft - (row.clientWidth - lit.offsetWidth) / 2;
  }, [group, open]);

  const toGroup = (id: Group) => {
    setGroup(id);
    asked.current = true;
    const head = body.current?.querySelector<HTMLElement>(`#set-g-${id}`);
    if (head && body.current) body.current.scrollTop = head.offsetTop - 8;
    head?.focus({ preventScroll: true });
  };
  const onScroll = () => {
    const el = body.current;
    if (!el || asked.current) return; // The group that was asked for stays lit until the list is moved by hand.
    const end = el.scrollTop + el.clientHeight >= el.scrollHeight - 2;
    const seen = end ? groups[groups.length - 1] : groups.filter(([id]) => (el.querySelector<HTMLElement>(`#set-g-${id}`)?.offsetTop ?? 0) <= el.scrollTop + 60).pop();
    if (seen) setGroup(seen[0]);
  };
  const head = (id: Group, name: string) => <h2 id={`set-g-${id}`} tabIndex={-1}>{name}</h2>;

  return (
    <dialog ref={box} className="set" aria-labelledby="set-title" onClose={onClose} onClick={(e) => { if (e.target === box.current) onClose(); }}>
      <header>
        <h1 id="set-title">Settings</h1>
        <span role="status">{said}</span>
        <button type="button" className="su-ib" aria-label="Close settings" onClick={onClose}><SuIcon name="x" /></button>
      </header>
      <nav ref={tabs} aria-label="Settings">
        {groups.map(([id, name]) => <button key={id} type="button" aria-current={group === id ? 'true' : undefined} onClick={() => toGroup(id)}>{name}</button>)}
      </nav>
      <div ref={body} className="set-body" onScroll={onScroll} onWheel={() => { asked.current = false; }} onPointerDown={() => { asked.current = false; }} onKeyDown={() => { asked.current = false; }}>
        {head('look', 'Appearance')}
        <div className="set-looks" role="group" aria-label="Appearance" data-row="look">
          {LOOKS.map((look) => (
            <button key={look} type="button" aria-pressed={prefs.look === look} onClick={() => set({ look })}>
              <Mini look={look} accent={prefs.accent} picture={picture} /><b>{LOOK_WORDS[look][0]}</b><span>{LOOK_WORDS[look][1]}</span>
            </button>
          ))}
        </div>
        {prefs.look === 'glass' ? (
          <Row id="see" name="See-through" note="Stops before words get hard to read.">
            <span className="set-see">Solid<input type="range" min={SEE.min} max={SEE.max} value={prefs.see} aria-labelledby="set-see" aria-valuetext={`${prefs.see}%`} onChange={(e) => set({ see: Number(e.target.value) })} />Clear</span>
          </Row>
        ) : null}
        <Row id="accent" name="Accent color" note="Marks what you’ve picked.">
          <div className="set-dots" role="group" aria-labelledby="set-accent">
            {ACCENTS.map((accent) => <button key={accent} type="button" data-su-accent={accent} aria-pressed={prefs.accent === accent} aria-label={ACCENT_WORDS[accent]} title={ACCENT_WORDS[accent]} onClick={() => set({ accent })}><i /></button>)}
          </div>
        </Row>
        <Row id="spacing" name="Spacing" note="Tight fits more on a laptop."><Pick id="spacing" all={[['roomy', 'Roomy'], ['tight', 'Tight']]} value={prefs.spacing} onPick={(spacing) => set({ spacing })} /></Row>
        <Row id="motion" name="Motion" note="Your computer’s own setting is followed first."><Pick id="motion" all={[['full', 'Full'], ['less', 'Less']]} value={prefs.motion} onPick={(motion) => set({ motion })} /></Row>

        {head('start', 'New clips')}
        <Row id="first" name="When you open a clip" note={prefs.first === 'editor' ? 'The versions are still there, at the side of the editor.'
          : camera ? 'A camera layout opens the editor first, so you can show Tiltup where your camera is.' : 'Pick the one you like, then switch off anything you don’t want.'}>
          <Pick id="first" all={[['three', 'Show me versions'], ['editor', 'Go to the editor']]} value={prefs.first} onPick={(first) => set({ first })} />
        </Row>
        <Row id="shape" name="Shape"><Pick id="shape" all={SHAPES} value={prefs.shape} onPick={(shape) => set({ shape })} /></Row>
        <Row id="layout" name="Layout" note={camera ? 'You show Tiltup where your camera is on each clip.' : undefined}>
          <Pick id="layout" all={LAYOUTS.map((id) => [id, plain(FORMATS.find((f) => f.id === id)!.name)] as const)} value={prefs.layout} onPick={(layout) => set({ layout })} />
        </Row>
        <Row id="quiet" name="Quiet gaps" note={prefs.quiet === 'cut' ? 'You’re told what was cut, and Undo brings it back. If over a third is quiet, nothing is cut.' : 'The gaps are marked, and you choose.'}>
          <Pick id="quiet" all={[['cut', 'Cut'], ['keep', 'Keep']]} value={prefs.quiet} onPick={(quiet) => set({ quiet })} />
        </Row>

        {head('words', 'Words and sound in new clips')}
        <div className="set-caps" data-row="caption">
          <b id="set-caption">Caption style</b>
          <Tiles label="Caption style">
            {CAPTION_ROWS.map(([id, name]) => <Tile key={id} demo={CAPTION_DEMO.get(id)!} state={BLANK} frames={frames} name={name} pressed={prefs.caption === id} onPick={() => set({ caption: id })} />)}
          </Tiles>
        </div>
        <Switch className="s-even" icon="sound" title="Even out the loudness" note="So your video isn’t quieter than the next one." on={prefs.even} onChange={(even) => set({ even })} />
        <Switch className="s-bleep" icon="cap" title="Bleep swear words" note="Bleeps the sound when your captions have a time for each word. The captions hide the words either way." on={prefs.bleep} onChange={(bleep) => set({ bleep })} />

        {head('saving', 'Saving')}
        <Row id="quality" name="Video quality" note={prefs.quality === 'best' ? 'The clearest picture, in a bigger file.' : 'The same size and length, in a smaller file.'}>
          <Pick id="quality" all={[['best', 'Best'], ['smaller', 'Smaller file']]} value={prefs.quality} onPick={(quality) => set({ quality })} />
        </Row>
        <Row id="keep" name="Keep my edits" note="After your last change."><Pick id="keep" all={KEEPS} value={asking?.to ?? keep} onPick={(to) => void keepFor(to)} /></Row>
        {asking ? (
          <div ref={question} className="ask" role="group" tabIndex={-1} aria-labelledby="set-asking">
            <p id="set-asking">{asking.names.length < 3 ? asking.names.join(' and ') : `${asking.names.slice(0, 2).join(', ')} and ${asking.names.length - 2} more`} {asking.names.length === 1 ? 'is' : 'are'} older than that and would be deleted now, with {asking.names.length === 1 ? 'its' : 'their'} post text. This can’t be undone.</p>
            <div className="row"><button type="button" className="sec" onClick={() => void keepFor(asking.to, true)}>Delete {asking.names.length === 1 ? 'it' : 'them'}</button><button type="button" className="su-tb" onClick={() => { setAsking(null); toKeep(); }}>Change nothing</button></div>
          </div>
        ) : null}
        {open && !inDesktop ? <EditProtection /> : null}
        <Switch className="s-undo" icon="undo" title="Keep undo steps" note={inDesktop ? 'Undo still works after the page reloads.' : 'Undo still works after you reload this tab.'} on={undo} onChange={(on) => { const ok = setRecovery(on); setUndo(recoveryEnabled()); tell(ok); }} />
        <Row id="things" name="Where your things are" note={`What Tiltup keeps ${HERE}, how much room it takes, and a copy of your edits to keep.`}>
          <button type="button" className="sec" onClick={() => { onClose(); onThings(); }}>Have a look</button>
        </Row>

        {touch ? null : <>
        {head('help', 'Shortcuts')}
        <Switch className="s-keys" icon="keys" title="One-key shortcuts" note="S splits, Delete removes." on={keys} onChange={(on) => { const ok = setSingleKeys(on); setKeys(singleKeysOn()); tell(ok); }} />
        <dl className="set-keys">{KEYS.filter(([, , single]) => keys || !single).map(([key, what]) => <div key={key}><dt>{what}</dt><dd><kbd>{key}</kbd></dd></div>)}</dl>
        </>}
        <Row id="reset" name="Start over" note="Puts back Tiltup’s own appearance, new clips and video quality. Your edits stay.">
          <button type="button" className="sec" disabled={!before && same(prefs, START)} onClick={startOver}>{before ? 'Undo' : 'Use Tiltup’s settings'}</button>
        </Row>

        {accounts ? (
          <>
            {head('account', 'Account')}
            <Row id="account" name={me ? me.name : 'Not signed in'} note={me ? `Signed in with ${siteName((me.ways.find((w) => w.current) ?? me.ways[0])?.provider ?? null)}.` : 'You don’t need an account to edit.'}>
              <button type="button" className="sec" onClick={onAccount}>{me ? 'Manage' : 'Sign in'}</button>
            </Row>
          </>
        ) : null}

        {head('about', 'About')}
        <Row id="helping" name="Help" note="Guides, common problems and how to write to us.">
          <a className="link" href={HELP_PAGE} target="_blank" rel="noopener noreferrer">Open the help page</a>
        </Row>
        <div className="set-about" data-row="about">
          <p>Tiltup is in beta. Your videos, edits and captions stay {HERE}. Nothing is sent anywhere{postingBuilt ? ' unless you post it' : ''}.</p>
          {accounts ? <p>If you sign in, Tiltup gets your account number and name from the site you choose. Your videos and edits still stay here.</p> : null}
          <p>Captions are made on this device too. The first time, Tiltup asks before it gets the 79 MB speech model.</p>
          <p>Tiltup is free software under the AGPL, version 3 or later, and comes with no warranty. {import.meta.env.MODE === 'desktop'
            ? 'Its licence is in LICENSE.txt and the licences of the software it uses are in the Notices folder. Both came with the app.' : null}</p>
          {import.meta.env.MODE === 'desktop' ? null : (
            <p>
              {import.meta.env.VITE_SOURCE_URL ? <><a className="link" href={import.meta.env.VITE_SOURCE_URL} target="_blank" rel="noopener noreferrer">Tiltup’s source code</a> · </> : null}
              <a className="link" href={`${import.meta.env.BASE_URL}LICENSE.txt`} target="_blank" rel="noopener noreferrer">Tiltup’s licence</a>{' · '}
              <a className="link" href={`${import.meta.env.BASE_URL}THIRD-PARTY-NOTICES.txt`} target="_blank" rel="noopener noreferrer">Licences of the software it uses</a>
            </p>
          )}
        </div>
      </div>
      <Preview prefs={prefs} picture={picture} />
    </dialog>
  );
}
