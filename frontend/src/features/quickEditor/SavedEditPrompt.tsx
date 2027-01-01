type Props = {
  /** The clip has been changed since it loaded, before this was answered. */
  edited: boolean;
  onPickUp: () => void;
  onStartFresh: () => void;
};

/**
 * The saved edit of this clip, offered until it is answered. Shown in both views, at the top
 * of the side panel. Changes made before answering are kept either way, so each button says
 * what happens to them.
 */
export default function SavedEditPrompt({ edited, onPickUp, onStartFresh }: Props) {
  return (
    <section className="cd-card" aria-label="Saved edit">
      <p className="cd-card__note">
        Pick up where you left off?
        {edited ? ' Undo brings back the changes you’ve made since.' : ''}
      </p>
      {/* What the browser keeps, and for how long, so the question is an informed one. */}
      <p className="cd-card__note qe-notice-stored">
        Reopen edits for 30 days after your last change. Cleanup runs when you open a clip, so edits can stay
        longer. This browser saves cuts, layout, captions, stickers and effects. Video and music stay out. Undo only carries over if you enabled it in this tab.
      </p>
      <div className="cd-card__actions">
        <button type="button" className="cd-btn" onClick={onPickUp}>
          Pick up
        </button>
        <button type="button" className="cd-btn cd-btn--line" onClick={onStartFresh}>
          {edited ? 'Keep this edit' : 'Start fresh'}
        </button>
      </div>
    </section>
  );
}
