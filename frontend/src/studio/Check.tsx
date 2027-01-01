import { useMemo, useState } from 'react';
import { lettersNote } from '../features/quickEditor/captionFonts';
import { cutQuietGaps } from '../features/quickEditor/deck';
import { cutOutputRange, getOutputDimensions, totalOutputDuration } from '../features/quickEditor/model';
import { stageClock } from '../features/quickEditor/stageFrame';
import type { Editor } from '../pages/QuickEditor';
import { isCaptioned, runChecks, type CheckRow } from './checks';
import { SuIcon, type IconName } from './icons';
import { NoClip } from './Front';
import { FEEDS, Feed, type Change, type FeedApp } from './parts';
import type { PostText } from './post';
import { clearOfButtons } from './ready';
import type { Tool } from './Editor';

/** What a row is about. One that is done gets a tick, and one to fix gets the warning. */
const ABOUT: Record<string, IconName> = { opening: 'play', quiet: 'cut', captions: 'cap', letters: 'cap', titles: 'cap', unwritten: 'cap', sound: 'sound', sharp: 'wide', length: 'clock' };

export default function Check({ ed, change, smaller, post, exported, saved, onDownload, onOpen, onPost, editWith }: {
  ed: Editor; change: Change; post: PostText;
  /** Exports come out smaller unless asked otherwise. */
  smaller: boolean;
  /** The last file made still matches the edit. */
  exported: boolean;
  /** And it has been downloaded. */
  saved: boolean;
  onDownload: () => void;
  onOpen: () => void; onPost: () => void;
  editWith: (tool: Tool | 'trim' | 'boxes', line?: string) => void;
}) {
  const { state } = ed;
  const [app, setApp] = useState<FeedApp>('tiktok');
  const rows = useMemo(() => runChecks({
    state, silences: ed.silences, missing: ed.missingBoxes, size: ed.sourceSize, recorded: ed.sourceRate,
    hasSound: Boolean(ed.sourceAudio), blocked: ed.cannotMake || null, font: ed.fontNews.problem, letters: lettersNote(state.captions.font, ed.fontNews.lacks), titleLacks: ed.fontNews.titleLacks,
  }), [state, ed.silences, ed.missingBoxes, ed.sourceSize, ed.sourceRate, ed.sourceAudio, ed.cannotMake, ed.fontNews]);
  if (!ed.sourceFile) return <div className="place"><NoClip title="Open a clip to check it" onOpen={onOpen}>Tiltup looks for anything that could spoil the post, like words behind an app’s buttons, then makes the video.</NoClip></div>;

  const fix = ({ id, line }: NonNullable<CheckRow['fix']>) => {
    if (id === 'boxes') editWith('boxes');
    if (id === 'lines') editWith('captions', line);
    if (id === 'trim') editWith('trim');
    if (id === 'music') editWith('sound');
    if (id === 'clear') change('Moved clear of the apps’ buttons', clearOfButtons(state));
    if (id === 'quiet') change('Cut the quiet', cutQuietGaps(state, ed.silences));
    if (id === 'loudness') change('Loudness evened out', { ...state, audio: { ...state.audio, normalize: true } });
    if (id === 'captions') change('Captions on', { ...state, captions: { ...state.captions, enabled: true } });
    if (id === 'rate') change('Plays at 60 frames a second', { ...state, fps: 60 });
    if (id === 'size') change('Captions made bigger', { ...state, captions: { ...state.captions, fontSize: 56 } });
    if (id === 'opening') {
      const first = state.segments[0];
      const quiet = ed.silences.find((s) => s.start <= first.sourceStart + 0.05 && s.end > first.sourceStart);
      // A little air before the first sound, so a word doesn't start clipped.
      if (quiet) change('Starts on the sound', cutOutputRange(state, 0, Math.max(0, (quiet.end - 0.08 - first.sourceStart) / first.speed)));
    }
  };
  const bad = rows.filter((r) => r.as === 'warn').length;
  const maybe = rows.filter((r) => r.as === 'note' && r.fix).length;
  const { width, height } = getOutputDimensions(state.aspect);
  const captioned = isCaptioned(state);
  const lines = state.captions.lines.length > 0;
  const stop = Boolean(ed.cannotMake) || !ed.timelineReady();
  const track = ed.sourceSound?.kind === 'sound' && state.segments.some((s) => !s.muted) ? ed.sourceSound.trackInfo : undefined;
  return (
    <div className="place chk">
      <section className="ck-phone" aria-label="In the feed">
        <div className="seg3" role="group" aria-label="See it in">{FEEDS.map(([id, name]) => <button key={id} type="button" aria-pressed={app === id} onClick={() => setApp(id)}>{name}</button>)}</div>
        <div className="ck-play">
          <Feed ed={ed} title={post.title} app={app} />
          <button type="button" className="ck-go" data-on={ed.isPlaying || undefined} aria-label={ed.isPlaying ? 'Pause' : 'Play'} onClick={ed.togglePlay}><SuIcon name={ed.isPlaying ? 'pause' : 'play'} size={26} /></button>
        </div>
      </section>

      <div className="ck-side">
        <div className="ck-all">
          <section className="ck-list" aria-labelledby="ck-head">
            <h1 id="ck-head">{bad ? `${bad} ${bad === 1 ? 'thing' : 'things'} to fix` : exported ? 'Ready to post' : 'Ready to export'}</h1>
            <p className="lead">{ed.fontNews.problem ? 'Fix the font first. The video can’t be saved without it.' : bad ? `You can export now and leave ${bad === 1 ? 'it, or fix it' : 'them, or fix them'} here.` : maybe ? `Nothing will get in the way. ${maybe === 1 ? 'One thing is' : `${maybe} things are`} worth a look.` : 'Nothing here will get in the way.'}</p>
            <ul>
              {rows.map((r) => (
                <li key={r.id} data-as={r.as}>
                  <SuIcon name={r.as === 'ok' ? 'tick' : r.as === 'warn' ? 'warn' : ABOUT[r.id] ?? 'check'} size={20} />
                  <span><b>{r.title}</b>{r.note}</span>
                  {r.fix ? <button type="button" className="sec sm" onClick={() => fix(r.fix!)}>{r.fix.label}</button> : null}
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="ck-other">
            <h2 id="ck-other">Other files</h2>
            <div className="files">
              {captioned ? <button type="button" disabled={stop} onClick={() => ed.makeFromReview(false, smaller)}><SuIcon name="down" size={17} />Without captions<em>.mp4</em></button> : null}
              <button type="button" disabled={stop} onClick={() => ed.makeFromReview(captioned, !smaller)}><SuIcon name="down" size={17} />{smaller ? 'Best quality' : 'Smaller file'}<em>.mp4</em></button>
              <button type="button" disabled={!lines} onClick={() => ed.handleExportSubtitles('srt')}><SuIcon name="cap" size={17} />Subtitles<em>{lines ? '.srt' : 'No captions yet'}</em></button>
              <button type="button" disabled={!lines} onClick={() => ed.handleExportSubtitles('vtt')}><SuIcon name="cap" size={17} />Subtitles for the web<em>{lines ? '.vtt' : 'No captions yet'}</em></button>
            </div>
          </section>
        </div>

        <section className="ck-exp" aria-label="Export">
          <p className="quiet">{width} × {height}, {state.fps} frames a second, {stageClock(totalOutputDuration(state))}. Made on this device. Nothing is uploaded.{track ? ` ${track}` : ''}</p>
          <div className="row">
            {exported ? <button type="button" className={saved ? 'sec' : 'pri'} onClick={onDownload}><SuIcon name="down" size={18} />{saved ? 'Download again' : 'Download'}</button>
              : <button type="button" className="pri" disabled={stop} onClick={() => ed.makeFromReview(captioned, smaller)}><SuIcon name="down" size={18} />Export</button>}
            <button type="button" className={exported && saved ? 'pri' : 'sec'} onClick={onPost}><SuIcon name="send" size={17} />Write the post</button>
          </div>
        </section>
      </div>
    </div>
  );
}
