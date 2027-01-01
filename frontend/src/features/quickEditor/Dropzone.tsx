import { useState } from 'react';
import sampleEdit from './sample/fill-camera-540.webp';
import './stageEntry.css';

type Props = {
  sampleLoading: boolean;
  error: string | null;
  onChooseFile: () => void;
  onDropFile: (file: File) => void;
  onLoadSample: () => void;
};

/** First open: pick a video from this device, or open the built-in sample. */
export default function Dropzone({ sampleLoading, error, onChooseFile, onDropFile, onLoadSample }: Props) {
  const [dragging, setDragging] = useState(false);
  return (
    <main className="cd-empty st-entry">
      <div
        className="cd-dropzone st-entry__pair"
        data-dragging={dragging ? 'true' : undefined}
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          const dropped = e.dataTransfer.files?.[0];
          if (dropped) onDropFile(dropped);
        }}
      >
        <div className="st-entry__intro">
          <h2>Drop a widescreen clip</h2>
          <p>Make a vertical video. Keep the whole picture or choose what fills the frame.</p>
          <div className="st-drop__actions">
            <button type="button" className="st-main st-main--big" onClick={onChooseFile}>
              Choose a clip
            </button>
            <button type="button" className="st-quiet st-quiet--big" disabled={sampleLoading} onClick={onLoadSample}>
              {sampleLoading ? 'Opening…' : 'Load the sample'}
            </button>
          </div>
          <p className="st-drop__fine">Your video stays on this device. No sign-in needed.</p>
          {error ? <p className="qe-error" role="alert">{error}</p> : null}
        </div>
        <figure>
          <img src={sampleEdit} alt="A close-up of a solar eclipse above the wide view of the mountains" width="540" height="960" />
          <figcaption>Sample edit · Camera on top · 8 seconds</figcaption>
        </figure>
      </div>
    </main>
  );
}
