import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { playPreviewSfx } from '../features/quickEditor/audioEngine';
import { CAPTION_FONTS, lettersNote, titleNote } from '../features/quickEditor/captionFonts';
import { captioning } from '../features/quickEditor/captionNews';
import { HIGHLIGHT_SWATCHES, highlightOf, inkFor } from '../features/quickEditor/colour';
import FormatWall from '../features/quickEditor/FormatWall';
import { FORMATS, type FormatId } from '../features/quickEditor/formats';
import { CAPTION_ROWS, matches, type CaptionStyle } from '../features/quickEditor/fx/catalog';
import { SOUND_ROWS, type SfxKind, type SoundGroup } from '../features/quickEditor/fx/sounds';
import { LayoutPanel, TranscriptCutter } from '../features/quickEditor/InspectorPanels';
import { SFX_LABELS } from '../features/quickEditor/labels';
import { AUTO_CAPTIONS } from '../features/quickEditor/Loadout';
import { cutOutputRanges, isHookSegment, nextEditorId, retimeEditedLine, totalOutputDuration, type CaptionLine, type QuickEditorState, type VoiceFxId } from '../features/quickEditor/model';
import { SPEECH_MODEL } from '../features/quickEditor/speechModel';
import { stageClock, withCamSplit } from '../features/quickEditor/stageFrame';
import { Fader, Segmented } from '../features/quickEditor/ui';
import { RATES, type Editor } from '../pages/QuickEditor';
import { SuIcon } from './icons';
import { Tile, Tiles, useDemoFrames, type Demo } from './media';
import { At, CaptionNews, Chips, Search, Switch, plain, useHandOver, type Change } from './parts';
import { SHAPES } from './prefs';

type ToolProps = { ed: Editor; change: Change };

/* ---------- Layout ---------- */

const PLAIN: FormatId[] = ['blur', 'gameplay'];
const WITH_CAMERA: FormatId[] = FORMATS.filter((f) => f.needsCam).map((f) => f.id);

export function LayoutTool({ ed }: { ed: Editor }) {
  const { state } = ed;
  const wall = (only: FormatId[]) => (
    <FormatWall only={only} words={plain} state={state} wall={ed.wall} videoEl={ed.videoEl} playhead={ed.playhead} stickersMap={ed.stickersMapRef.current} stickerLoads={ed.stickerLoads}
      sourceAspect={ed.sourceAspect} disabled={!ed.timelineReady()} onFocus={ed.handleFocusFormat} />
  );
  return (
    <>
      <Segmented label="Shape" options={SHAPES.map(([value, label]) => ({ value, label }))} value={state.aspect} onChange={ed.handleAspect} size="sm" />
      {wall(PLAIN)}
      <div className="t-head"><h2>Got a camera in the clip?</h2><p className="quiet">Show Tiltup where it is once, then pick where it goes.</p></div>
      {wall(WITH_CAMERA)}
      {ed.stacked ? (
        <Fader label="Camera size" value={Math.round(state.camSplitRatio * 100)} min={20} max={60} unit="%"
          onChange={(v) => ed.tweak('camSplit', (prev) => withCamSplit(prev, ed.sourceAspect, v / 100))} />
      ) : null}
      {state.layoutMode === 'pip_corner' ? (
        <Fader label="Camera size" value={Math.round(state.pipScale * 100)} min={18} max={50} unit="%"
          onChange={(v) => ed.tweak('pipScale', (prev) => ({ ...prev, pipScale: v / 100 }))} />
      ) : null}
      <details className="more">
        <summary>Stickers, saved boxes and frame rate<SuIcon name="chev" size={16} /></summary>
        <Segmented label="Frame rate" options={RATES} value={state.fps} onChange={ed.handleFps} size="sm" />
        <LayoutPanel extrasOnly state={state} commit={ed.commit} tweak={ed.tweak} playhead={ed.playhead} presets={ed.presets} cardSizes={ed.wall.sizes}
          onPresetsChange={ed.setPresets} onAddStickerFile={ed.handleAddStickerFile} onEditCrops={ed.editCrops} onSaveEmote={ed.handleSaveEmote} />
      </details>
    </>
  );
}

/* ---------- Captions ---------- */

export const CAPTION_DEMO = new Map<CaptionStyle, Demo>(CAPTION_ROWS.map(([id]) => [id, { kind: 'caption', id }]));
const COLOR_NAMES = ['Yellow', 'Green', 'Cyan', 'Red', 'Orange', 'Violet'] as const;

function Line({ ed, line, n, onEdit }: { ed: Editor; line: CaptionLine; n: number; onEdit: () => void }) {
  // Typing retimes from the line as it was when the field took the focus, so a word deleted and typed again gets its time back.
  const base = useRef<CaptionLine | null>(null);
  return (
    <li>
      <button type="button" className="t-at" aria-label={`Go to line ${n}, ${stageClock(line.start)}`} onClick={() => ed.handleSeek(line.start + 0.02)}>{stageClock(line.start)}</button>
      <input type="text" dir="auto" value={line.text} data-line={line.id} maxLength={300} aria-label={`Line ${n}`} placeholder="Type what’s said"
        onFocus={() => { base.current = line; }} onBlur={() => { base.current = null; }}
        onChange={(e) => {
          const was = base.current;
          const from = was && was.start === line.start && was.end === line.end ? was : line;
          const { text, words } = retimeEditedLine(from, e.target.value);
          ed.tweak(`caption:${line.id}`, (prev) => ({ ...prev, captions: { ...prev.captions, lines: prev.captions.lines.map((l) => (l.id === line.id ? { ...l, text, words } : l)) } }));
        }} />
      <button type="button" className="su-ib" aria-label={`Change when line ${n} shows, or remove it`} title="When it shows, or remove it" onClick={onEdit}><SuIcon name="clock" size={17} /></button>
    </li>
  );
}

const inWords = (names: readonly string[]) => names.join(', ').replace(/, ([^,]*)$/, ' and $1');

export function CaptionsTool({ ed, change, onEdit }: ToolProps & { onEdit: (id: string) => void }) {
  const { state, captionStatus } = ed;
  const { captions } = state;
  const { lines } = captions;
  const file = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const added = useRef<string | null>(null);
  const frames = useDemoFrames(ed.videoEl, ed.sourceUrl);
  const { busy, text: news, failed } = captioning(captionStatus);
  const canHear = AUTO_CAPTIONS && (Boolean(ed.sourceAudio) || busy);
  // The tiles only care about the color and the font, so typing a line doesn't draw eighteen pictures again.
  const latest = useRef(state);
  latest.current = state;
  const { lostFonts } = ed;
  const tryAgain = useHandOver(lostFonts, () => document.querySelector<HTMLElement>('.t-fonts [aria-pressed="true"]'));
  const tile = useMemo(() => ({ ...latest.current }), [captions.highlightColor, captions.font, state.fps, lostFonts]); // eslint-disable-line react-hooks/exhaustive-deps
  const fontTiles = useMemo(() => CAPTION_FONTS.map((f) => ({ ...latest.current, captions: { ...latest.current.captions, font: f.id } })), [captions.highlightColor, state.fps, lostFonts]); // eslint-disable-line react-hooks/exhaustive-deps
  const fontDemo = useMemo<Demo>(() => ({ kind: 'caption', id: captions.style, zoom: 1.45 }), [captions.style]);
  const timed = lines.some((l) => l.words?.length);
  const set = (text: string, patch: Partial<QuickEditorState['captions']>) => change(text, { ...state, captions: { ...captions, ...patch } });

  useEffect(() => {
    if (!added.current) return;
    const input = list.current?.querySelector<HTMLInputElement>(`[data-line="${added.current}"]`);
    if (input) { added.current = null; input.focus(); }
  }, [lines]);
  const type = () => {
    const id = nextEditorId('cap');
    added.current = id;
    const total = totalOutputDuration(state);
    const start = Number(Math.max(0, Math.min(ed.playhead.get(), total - 0.4)).toFixed(2));
    const line = { id, start, end: Number(Math.min(total, start + 1.8).toFixed(2)), text: '' };
    set('Caption added', { enabled: true, lines: [...lines, line].sort((a, b) => a.start - b.start) });
  };
  const make = canHear ? (
    <button type="button" className={lines.length && !busy ? 'sec' : 'pri'} onClick={ed.autoCaptions}><SuIcon name={busy ? 'x' : 'cap'} size={17} />{busy ? 'Stop' : lines.length ? 'Make them again' : 'Write the captions for me'}</button>
  ) : null;

  return (
    <>
      <CaptionNews status={captionStatus} />
      {lines.length ? (
        <Switch icon="cap" title="Show captions" note={`${lines.length} ${lines.length === 1 ? 'line' : 'lines'}, on the preview and in the video.`} on={captions.enabled} onChange={(enabled) => set(enabled ? 'Captions on' : 'Captions off', { enabled })} />
      ) : (
        <div className="t-start">
          {make}
          {canHear ? <p className="quiet">English only. The first time, it gets a {SPEECH_MODEL.megabytes} MB speech model. Your video stays on this device.</p>
            : ed.sourceAudio ? null : <p className="quiet">This clip has no sound to write captions from. You can still type them.</p>}
        </div>
      )}
      {busy ? <div className="t-busy"><p>{news}</p><progress max={100} value={captionStatus.state === 'loading' || captionStatus.state === 'transcribing' ? captionStatus.progress ?? undefined : undefined} aria-label="Captions" /></div>
        : news ? <p className={failed ? 'qe-error' : 'quiet'}>{news}</p> : null}
      <div className="t-row">
        {lines.length ? make : null}
        <button type="button" className="sec" onClick={type}><SuIcon name="plus" size={16} />Type a line</button>
        <button type="button" className="sec" title="An .srt or .vtt file" onClick={() => file.current?.click()}><SuIcon name="folder" size={16} />Use a subtitle file</button>
        <input ref={file} type="file" hidden accept=".srt,.vtt,text/plain" aria-label="Subtitle file" onChange={(e) => { const f = e.target.files?.[0]; if (f) ed.importSubtitles(f); e.target.value = ''; }} />
      </div>

      {lines.length ? (
        <section className="t-part">
          <h2>What they say</h2>
          <ul className="t-lines" ref={list}>{lines.map((line, i) => <Line key={line.id} ed={ed} line={line} n={i + 1} onEdit={() => onEdit(line.id)} />)}</ul>
        </section>
      ) : null}

      <section className="t-part">
        <h2>How they look</h2>
        <h3>Font</h3>
        <Tiles label="Caption font" className="tiles t-fonts">
          {CAPTION_FONTS.map((f, i) => (
            <Tile key={f.id} demo={fontDemo} state={fontTiles[i]} frames={frames} name={f.name} pressed={captions.font === f.id} onPick={() => set(`${f.name} font`, { font: f.id })} />
          ))}
        </Tiles>
        <p className="quiet" role="status">{lettersNote(captions.font, ed.fontNews.lacks)}</p>
        {lostFonts?.length ? (
          <div className="t-lost" {...tryAgain}>
            <p className="quiet">{lostFonts.length === 1 ? `${lostFonts[0]} didn’t load, so its tile shows another font.` : `${inWords(lostFonts)} didn’t load, so their tiles show another font.`}</p>
            <button type="button" className="sec sm" onClick={() => void ed.retryFonts()}>Try again</button>
          </div>
        ) : null}
        <h3>Style</h3>
        <Tiles label="Caption style" className="tiles t-caps">
          {CAPTION_ROWS.map(([id, name]) => (
            <Tile key={id} demo={CAPTION_DEMO.get(id)!} state={tile} frames={frames} name={name} pressed={captions.style === id} onPick={() => set(`${name} captions`, { style: id })} />
          ))}
        </Tiles>
        <div className="t-colors" role="group" aria-label="Color of the word being said">
          <span aria-hidden="true">Spoken word</span>
          {HIGHLIGHT_SWATCHES.map((color, i) => {
            const on = highlightOf(captions.highlightColor) === color;
            return (
              <button key={color} type="button" aria-label={COLOR_NAMES[i]} aria-pressed={on} title={COLOR_NAMES[i]} style={{ '--c': color, color: inkFor(color) } as CSSProperties}
                onClick={() => set(`${COLOR_NAMES[i]} words`, { highlightColor: color })}>{on ? <SuIcon name="tick" size={15} /> : null}</button>
            );
          })}
        </div>
        <Fader label="How high they sit" value={Math.round(captions.yRatio * 100)} min={18} max={70} unit="%"
          onChange={(v) => ed.tweak('captionY', (prev) => ({ ...prev, captions: { ...prev.captions, yRatio: v / 100 } }))} />
      </section>

      <section className="t-part">
        <label className="field"><span>Headline at the top<em>{state.hookHeadline.length} of 60</em></span>
          <input type="text" dir="auto" name="headline" maxLength={60} value={state.hookHeadline} placeholder="Wait for the last second" onChange={(e) => ed.tweak('hookHeadline', (prev) => ({ ...prev, hookHeadline: e.target.value }))} />
          <small className="quiet">{state.segments.some(isHookSegment) ? 'Shows while the opening plays.' : 'Stays up for the whole clip.'}</small>
        </label>
        <p className="quiet" role="status">{titleNote(state.hookHeadline, ed.fontNews.titleLacks)}</p>
      </section>

      <section className="t-part">
        <h2>Swearing</h2>
        <Switch icon="eye" title="Hide swear words" note="Puts stars over them in the captions." on={captions.profanityMask} onChange={(profanityMask) => set(profanityMask ? 'Swear words hidden' : 'Swear words shown', { profanityMask })} />
        {timed ? <Switch icon="sound" title="Beep them too" note="Covers each one in the sound." on={captions.bleep && captions.profanityMask} disabled={!captions.profanityMask} onChange={(bleep) => set(bleep ? 'Beeps on' : 'Beeps off', { bleep })} /> : null}
      </section>

      {timed ? (
        <details className="more">
          <summary>Cut the video by its words<SuIcon name="chev" size={16} /></summary>
          <p className="quiet">Press the words you don’t want. The video under them goes too.</p>
          <TranscriptCutter lines={lines} playhead={ed.playhead} onSeek={ed.handleSeek} onCut={(ranges) => change('Words cut out', cutOutputRanges(state, ranges))} />
        </details>
      ) : null}
    </>
  );
}

/* ---------- Sound ---------- */

const VOICES: ReadonlyArray<{ id: VoiceFxId; name: string }> = [
  { id: 'none', name: 'As recorded' }, { id: 'comms_radio', name: 'Radio' }, { id: 'megaphone', name: 'Megaphone' }, { id: 'deep_bass', name: 'Deep' }, { id: 'reverb', name: 'Big room' },
];
const SOUND_CHIPS = (['All', 'Hits', 'Moves', 'Cues', 'Moods'] as const).map((id) => ({ id, name: id }));
const seconds = (v: number) => `${v.toFixed(1)} s`;

export function SoundTool({ ed, change, onEdit }: ToolProps & { onEdit: (id: string) => void }) {
  const { state } = ed;
  const { audio } = state;
  const { music, sfxCues } = audio;
  const hasSound = Boolean(ed.sourceAudio);
  const file = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [group, setGroup] = useState<'All' | SoundGroup>('All');
  const [sound, setSound] = useState<SfxKind | null>(null);
  const rows = SOUND_ROWS.filter((r) => (query || group === 'All' || r[2] === group) && matches(query, r[1], r[2]));
  const set = (text: string, patch: Partial<QuickEditorState['audio']>) => change(text, { ...state, audio: { ...audio, ...patch } });
  const setMusic = (key: string, patch: Partial<NonNullable<typeof music>>) => ed.tweak(`music:${key}`, (prev) => (prev.audio.music ? { ...prev, audio: { ...prev.audio, music: { ...prev.audio.music, ...patch } } } : prev));
  const add = (kind: SfxKind) => {
    const time = Number(ed.playhead.get().toFixed(2));
    set(`${SFX_LABELS[kind]} added at ${stageClock(time)}`, { sfxCues: [...sfxCues, { id: nextEditorId('sfx'), kind, time, volume: 0.85 }] });
  };

  return (
    <>
      {hasSound ? (
        <section className="t-part">
          <Fader label="Volume" value={Math.round(audio.masterVolume * 100)} min={0} max={150} unit="%"
            onChange={(v) => ed.tweak('masterVolume', (prev) => ({ ...prev, audio: { ...prev.audio, masterVolume: v / 100 } }))} />
          <Switch icon="sound" title="Even out the loudness" note="As loud as most videos in the apps." on={audio.normalize} onChange={(normalize) => set(normalize ? 'Loudness evened out' : 'Loudness left alone', { normalize })} />
          <Switch icon="user" title="Clearer voice" note="Less rumble, and speech stands out." on={audio.voiceBoost} onChange={(voiceBoost) => set(voiceBoost ? 'Clearer voice on' : 'Clearer voice off', { voiceBoost })} />
        </section>
      ) : <p className="t-none">This clip has no sound of its own. Add music or a sound below.</p>}

      <section className="t-part">
        <h2>Music</h2>
        <input ref={file} type="file" accept="audio/*" hidden aria-label="Music file" onChange={(e) => { const f = e.target.files?.[0]; if (f) ed.addMusicFile(f); e.target.value = ''; }} />
        {music ? (
          <>
            <div className="t-song"><SuIcon name="sound" /><b title={music.name}>{music.name}</b>
              <button type="button" className="sec sm" onClick={() => file.current?.click()}>Change</button>
              <button type="button" className="su-ib" aria-label={`Remove ${music.name}`} title="Remove" onClick={ed.handleRemoveMusic}><SuIcon name="trash" size={17} /></button>
            </div>
            <Fader label="Music volume" value={Math.round(music.volume * 100)} min={0} max={100} unit="%" onChange={(v) => setMusic('volume', { volume: v / 100 })} />
            {hasSound ? <Switch icon="chat" title="Quieter while someone talks" note="Comes back up when they stop." on={music.duckUnderVoice} onChange={(duckUnderVoice) => set(duckUnderVoice ? 'Music dips under talking' : 'Music stays level', { music: { ...music, duckUnderVoice } })} /> : null}
            <Switch icon="redo" title="Repeat to the end" note="Starts again if the song is shorter than the clip." on={music.loop} onChange={(loop) => set(loop ? 'Music repeats' : 'Music plays once', { music: { ...music, loop } })} />
            <Fader label="Fade in" value={music.fadeIn} min={0} max={3} step={0.1} format={seconds} onChange={(v) => setMusic('fadeIn', { fadeIn: v })} />
            <Fader label="Fade out" value={music.fadeOut} min={0} max={3} step={0.1} format={seconds} onChange={(v) => setMusic('fadeOut', { fadeOut: v })} />
          </>
        ) : (
          <>
            <button type="button" className="sec wide" onClick={() => file.current?.click()}><SuIcon name="plus" size={16} />Add music from this device</button>
            <p className="quiet">Use a song you’re allowed to post. It isn’t uploaded.</p>
          </>
        )}
      </section>

      {hasSound ? (
        <section className="t-part">
          <h2>Voice effect</h2>
          <Chips label="Voice effect" all={VOICES} value={audio.voiceFx} onChange={(voiceFx) => set(voiceFx === 'none' ? 'Voice as recorded' : `${VOICES.find((v) => v.id === voiceFx)!.name} voice`, { voiceFx })} />
        </section>
      ) : null}

      <section className="t-part">
        <h2>Sound effects</h2>
        {sfxCues.length ? (
          <ul className="t-lines t-cues">
            {[...sfxCues].sort((a, b) => a.time - b.time).map((cue) => (
              <li key={cue.id}>
                <button type="button" className="t-at" aria-label={`Go to ${SFX_LABELS[cue.kind]}, ${stageClock(cue.time)}`} onClick={() => ed.handleSeek(cue.time)}>{stageClock(cue.time)}</button>
                <button type="button" className="t-name" title="Volume, or remove it" onClick={() => onEdit(cue.id)}>{SFX_LABELS[cue.kind]}</button>
                <button type="button" className="su-ib" aria-label={`Remove ${SFX_LABELS[cue.kind]} at ${stageClock(cue.time)}`} title="Remove" onClick={() => set(`${SFX_LABELS[cue.kind]} removed`, { sfxCues: sfxCues.filter((c) => c.id !== cue.id) })}><SuIcon name="trash" size={17} /></button>
              </li>
            ))}
          </ul>
        ) : null}
        <Search value={query} onChange={setQuery} label={`Search ${SOUND_ROWS.length} sounds`} />
        {query ? null : <Chips label="Kind of sound" all={SOUND_CHIPS} value={group} onChange={setGroup} />}
        {rows.length ? (
          <Tiles label="Press one to hear it" className="t-sounds">
            {rows.map(([id, name]) => <button key={id} type="button" aria-pressed={sound === id} onClick={() => { setSound(id); playPreviewSfx(id); }}><SuIcon name="play" size={15} />{name}</button>)}
          </Tiles>
        ) : <div className="none"><b>No sound by that name</b><p>Try hit, whoosh or ding.</p><button type="button" className="sec" onClick={() => setQuery('')}>Show every sound</button></div>}
        {hasSound && sfxCues.length ? <Switch icon="chat" title="Quieter voice under sounds" note="Drops the clip a little so each one lands." on={audio.autoDuckSfx} onChange={(autoDuckSfx) => set(autoDuckSfx ? 'Voice dips under sounds' : 'Voice stays level', { autoDuckSfx })} /> : null}
        {sound ? <div className="t-add">
          <button type="button" className="pri" onClick={() => add(sound)}>Add {SFX_LABELS[sound].toLowerCase()} at <At playhead={ed.playhead} /></button>
        </div> : null}
      </section>
    </>
  );
}
