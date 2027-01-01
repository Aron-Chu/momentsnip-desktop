import { useId, useLayoutEffect, useRef } from 'react';
import './engineNotices.css';

type Props = {
  /** The question. The dialog is open while this is set. */
  title: string | null;
  body: string;
  /** The safe answer: first, so it takes the focus, and what Escape does. */
  cancelLabel: string;
  confirmLabel: string;
  /** A `qe-confirm-` name for this question, e.g. `qe-confirm-silent`. */
  name: string;
  onCancel: () => void;
  onConfirm: () => void;
};

/**
 * A question asked before something that can't be taken back. Modal, so nothing
 * else changes while it waits; Escape and the first button both keep things as
 * they are.
 */
export default function ConfirmDialog({ title, body, cancelLabel, confirmLabel, name, onCancel, onConfirm }: Props) {
  const ref = useRef<HTMLDialogElement | null>(null);
  const headingId = useId();
  const open = title !== null;

  // A layout effect, so the page stops being inert before other effects move the focus on.
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    // showModal focuses the first button, the safe one.
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`qe-confirm ${name}`}
      aria-labelledby={headingId}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      {open ? (
        <>
          <h2 id={headingId} className="qe-confirm__title">
            {title}
          </h2>
          <p className="qe-confirm__body">{body}</p>
          <div className="qe-confirm__actions">
            <button type="button" className="cd-btn cd-btn--line" onClick={onCancel}>
              {cancelLabel}
            </button>
            <button type="button" className="cd-btn" onClick={onConfirm}>
              {confirmLabel}
            </button>
          </div>
        </>
      ) : null}
    </dialog>
  );
}
