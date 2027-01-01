import { memo, useState } from 'react';
import { channelPresetFrom, channelPresetsStorage } from './model';
import type { ChannelLayoutPreset, QuickEditorState } from './model';

const NOT_STORED = 'This browser could not save presets. Allow this site to store data, then try again.';

type Props = {
  state: QuickEditorState;
  onPresetsChange: (presets: ChannelLayoutPreset[]) => void;
};

/** Saves the boxes, layout and caption look under a streamer's name, as Pro's crop presets do. */
function RememberStreamer({ state, onPresetsChange }: Props) {
  const [name, setName] = useState('');
  /** The name last saved, and the edit it was saved from: a later change to the edit takes the note away. */
  const [saved, setSaved] = useState<{ name: string; state: QuickEditorState } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const trimmed = name.trim();

  const remember = () => {
    if (!trimmed) return;
    // Against the stored list, not this tab's copy, so a name another tab saved is replaced, not doubled.
    const next = channelPresetsStorage.upsert(channelPresetFrom(state, trimmed, channelPresetsStorage.load()));
    if (!next) {
      setSaved(null);
      setError(NOT_STORED);
      return;
    }
    setError(null);
    setSaved({ name: trimmed, state });
    onPresetsChange(next);
  };

  const note = saved && saved.state === state ? `Remembered for ${saved.name}. It’s under Crop presets in Pro.`
    : trimmed ? '' : 'Type a name to save these boxes, the layout and the caption look for the next clip.';

  return (
    <div className="cd-remember">
      <div className="cd-remember__row">
        <input
          type="text"
          className="qe-input"
          aria-label="Streamer name"
          placeholder="Streamer name"
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            // Enter that confirms IME text is not a save.
            if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) remember();
          }}
        />
        <button type="button" className="cd-btn cd-btn--line cd-btn--small" disabled={!trimmed} onClick={remember}
          title={trimmed ? undefined : 'Type a name first'}>
          Remember for this streamer
        </button>
      </div>
      {/* Stays mounted, so the note is announced when its text arrives. */}
      <p className="cd-stage__note" role="status">
        {note}
      </p>
      {error ? (
        <p className="qe-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export default memo(RememberStreamer);
