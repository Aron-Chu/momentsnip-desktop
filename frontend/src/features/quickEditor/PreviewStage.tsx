import { memo } from 'react';
import type { ReactNode } from 'react';
import { GUIDE_BANDS } from './deck';
import type { SafeZoneIssue } from './deck';
import type { OutputAspect } from './model';
import { StageIcon } from './StageIcons';

/** Preview shows the clip; crop puts the source panel into Adjust boxes. */
export type StageMode = 'preview' | 'crop';

type Props = {
  /** The optional screen guide: roughly where short-video apps put their buttons and text. */
  guide: boolean;
  issue: SafeZoneIssue | null;
  onFixIssue: (() => void) | null;
  aspect: OutputAspect;
  /** Opens the review, large. */
  onEnlarge: () => void;
  /** The preview canvas. */
  children: ReactNode;
  /** Drawn over the preview, above the guide: the drag line. */
  overlay?: ReactNode;
  /** Under the frame: the pads when they are open. */
  below?: ReactNode;
};

const ASPECT_RATIO: Record<OutputAspect, string> = { '9:16': '9 / 16', '1:1': '1 / 1', '16:9': '16 / 9' };

/**
 * The output column: the clip as it will be made, in a still frame, with the
 * optional screen guide and a note when something may sit under it.
 */
function PreviewStage({ guide, issue, onFixIssue, aspect, onEnlarge, children, overlay, below }: Props) {
  const showGuide = guide && aspect === '9:16';
  return (
    <section className="st-output" aria-label="Preview">
      <div className="st-shell">
        <div className="st-frame st-portrait" data-aspect={aspect} style={{ aspectRatio: ASPECT_RATIO[aspect] }}>
          {children}
          {showGuide ? (
            <div className="st-guide" aria-hidden="true">
              {GUIDE_BANDS.map((band) => (
                <span
                  key={band.name}
                  data-band={band.name}
                  style={{
                    left: `${band.x * 100}%`,
                    top: `${band.y * 100}%`,
                    width: `${band.w * 100}%`,
                    height: `${band.h * 100}%`,
                  }}
                />
              ))}
            </div>
          ) : null}
          {overlay}
          <button type="button" className="st-round st-zoom" aria-label="Enlarge preview" onClick={onEnlarge}>
            <StageIcon name="expand" />
          </button>
        </div>
      </div>
      {issue ? (
        <div className="st-flag" role="status">
          <span>
            {issue.what} may sit under an app&rsquo;s {issue.band}.
          </span>
          {onFixIssue ? (
            <button type="button" className="st-quiet" onClick={onFixIssue}>
              Move it in
            </button>
          ) : null}
        </div>
      ) : null}
      {below}
    </section>
  );
}

export default memo(PreviewStage);
